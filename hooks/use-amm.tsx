import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js'
import { useConnection } from '@/components/solana/solana-provider'
import { UseMutationResult, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useWalletUi } from '@/components/solana/use-wallet-ui'
import { ProgramAddress, TOKEN_PROGRAM_ID } from '@/constants/program-address'
import {
  asInstructionData,
  encodeInstruction,
  getAssociatedTokenAddress,
  getPoolAddress,
  getPoolTokenAddress,
  getAmmOut,
  publicKeyFromBytes,
  readU64le,
  solToLamports,
  u64le,
} from './program-helpers'
import { useSendProtocolTransaction } from './use-send-protocol-transaction'

/**
 * AMM program (protocol-contracts):
 *   disc 0 = init, data [0][init_sol u64le][init_token u64le],
 *            accounts [authority (W,S), pool (W), pool_token (W),
 *                      authority_ata (W), mint, token_program, system]
 *   disc 1 = swap, data [1][amount_in u64le][min_out u64le][direction u8],
 *            accounts [user (W,S), user_ata (W), pool (W), pool_token (W),
 *                      mint, token_program, system]
 *
 * Pool data (73 bytes): authority(32) | mint(32) | sol_reserve(8) | bump(1)
 * direction 0 = SOL → token, 1 = token → SOL
 */
export const SWAP_SOL_TO_TOKEN = 0
export const SWAP_TOKEN_TO_SOL = 1

/** Live pool reserves and price, decoded from the two pool accounts. */
export interface PoolState {
  pool: PublicKey
  poolToken: PublicKey
  authority: PublicKey
  mint: PublicKey
  /** SOL held by the pool (lamports). */
  solReserve: bigint
  /** Tokens held by the pool token account (base units). */
  tokenReserve: bigint
}

async function fetchPoolState(connection: import('@solana/web3.js').Connection): Promise<PoolState | null> {
  const pool = getPoolAddress()
  const poolToken = getPoolTokenAddress()

  const [poolAccount, poolTokenAccount] = await connection.getMultipleAccountsInfo([pool, poolToken])
  // Pool not initialized yet (the state PDA holds no data).
  if (!poolAccount || poolAccount.data.length < 73) return null
  if (!poolTokenAccount) return null

  const data = poolAccount.data
  const authority = publicKeyFromBytes(data.subarray(0, 32))
  const mint = publicKeyFromBytes(data.subarray(32, 64))
  const solReserve = readU64le(data, 64)

  // Token reserve lives in the SPL token account: amount is at offset 64.
  const tokenData = poolTokenAccount.data
  const tokenReserve = tokenData.length >= 72 ? readU64le(tokenData, 64) : 0n

  return { pool, poolToken, authority, mint, solReserve, tokenReserve }
}

export const POOL_STATE_QUERY_KEY = 'amm-pool-state'

export function useGetPoolState() {
  const connection = useConnection()
  return useQuery({
    queryKey: [POOL_STATE_QUERY_KEY, { endpoint: connection.rpcEndpoint }],
    queryFn: () => fetchPoolState(connection),
    staleTime: 10_000,
  })
}

export function useInvalidatePoolState() {
  const queryClient = useQueryClient()
  const connection = useConnection()
  return () =>
    queryClient.invalidateQueries({
      queryKey: [POOL_STATE_QUERY_KEY, { endpoint: connection.rpcEndpoint }],
    })
}

/** Client-side quote matching the on-chain 997/1000 constant-product math. */
export function quoteSwap(
  amountIn: bigint,
  pool: PoolState,
  direction: number,
): bigint {
  return direction === SWAP_SOL_TO_TOKEN
    ? getAmmOut(amountIn, pool.solReserve, pool.tokenReserve)
    : getAmmOut(amountIn, pool.tokenReserve, pool.solReserve)
}

/** Fee-inclusive output for a UI display (SOL in → token base units out). */
export function quoteSwapDisplay(
  amountInSol: number,
  pool: PoolState,
  direction: number,
): { amountIn: bigint; amountOut: bigint } {
  const amountIn =
    direction === SWAP_SOL_TO_TOKEN ? solToLamports(amountInSol) : BigInt(Math.round(amountInSol * 1_000_000))
  return { amountIn, amountOut: quoteSwap(amountIn, pool, direction) }
}

export function useSwap(): UseMutationResult<
  { signature: string },
  Error,
  { amountIn: bigint; direction: number; slippageBps: number }
> {
  const sender = useSendProtocolTransaction('Amm-Swap')
  const poolState = useGetPoolState()
  const invalidatePool = useInvalidatePoolState()

  return useMutation({
    mutationKey: sender.mutationKey,
    mutationFn: async ({ amountIn, direction, slippageBps }) => {
      const pool = poolState.data
      if (!pool) throw new Error('Pool not initialized')

      // Quote with the same 997/1000 math the program uses, then apply the
      // slippage floor; the program enforces min_out on-chain.
      const amountOut = quoteSwap(amountIn, pool, direction)
      if (amountOut <= 0n) throw new Error('Trade too small for current reserves')
      const minOut = (amountOut * (10_000n - BigInt(Math.round(slippageBps * 100)))) / 10_000n

      const { signature } = await sender.mutateAsync(async (address) => {
        const userAta = getAssociatedTokenAddress(address, pool.mint)
        return [
          new TransactionInstruction({
            keys: [
              { pubkey: address, isSigner: true, isWritable: true },
              { pubkey: userAta, isSigner: false, isWritable: true },
              { pubkey: pool.pool, isSigner: false, isWritable: true },
              { pubkey: pool.poolToken, isSigner: false, isWritable: true },
              { pubkey: pool.mint, isSigner: false, isWritable: false },
              { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
              { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
            ],
            programId: ProgramAddress.Amm,
            data: asInstructionData(
              encodeInstruction(1, u64le(amountIn), u64le(minOut), new Uint8Array([direction])),
            ),
          }),
        ]
      })
      return { signature }
    },
    onSettled: () => void invalidatePool(),
  })
}

export function useInitPool(): UseMutationResult<
  { signature: string },
  Error,
  { initSol: number; initTokenBaseUnits: bigint }
> {
  const sender = useSendProtocolTransaction('Amm-Init')
  const invalidatePool = useInvalidatePoolState()

  return useMutation({
    mutationKey: sender.mutationKey,
    mutationFn: async ({ initSol, initTokenBaseUnits }) => {
      if (initSol <= 0 || initTokenBaseUnits <= 0n) throw new Error('Initial amounts must be positive')

      const { signature } = await sender.mutateAsync(async (address, connection) => {
        // The mint isn't on-chain anywhere until init — convention: the
        // caller's first non-zero SPL token account holds the test token.
        const mint = await findFirstTokenMint(address, connection)
        if (!mint) throw new Error('No token account found — get test tokens first')

        const authorityAta = getAssociatedTokenAddress(address, mint)
        return [
          new TransactionInstruction({
            keys: [
              { pubkey: address, isSigner: true, isWritable: true },
              { pubkey: getPoolAddress(), isSigner: false, isWritable: true },
              { pubkey: getPoolTokenAddress(), isSigner: false, isWritable: true },
              // Writable: the program CPIs a token Transfer with this as source.
              { pubkey: authorityAta, isSigner: false, isWritable: true },
              { pubkey: mint, isSigner: false, isWritable: false },
              { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
              { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
            ],
            programId: ProgramAddress.Amm,
            data: asInstructionData(encodeInstruction(0, u64le(solToLamports(initSol)), u64le(initTokenBaseUnits))),
          }),
        ]
      })
      return { signature }
    },
    onSettled: () => void invalidatePool(),
  })
}

/** The mint of the wallet's first SPL token account (test-token convention). */
async function findFirstTokenMint(address: PublicKey, connection: import('@solana/web3.js').Connection): Promise<PublicKey | null> {
  const response = await connection.getParsedTokenAccountsByOwner(address, {
    programId: TOKEN_PROGRAM_ID,
  })
  for (const { account } of response.value) {
    const info = account.data.parsed?.info
    const mint = info?.mint
    const amount = info?.tokenAmount?.amount
    if (typeof mint === 'string' && typeof amount === 'string' && BigInt(amount) > 0n) {
      return new PublicKey(mint)
    }
  }
  return null
}

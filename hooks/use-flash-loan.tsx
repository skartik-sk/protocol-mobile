import {
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js'
import { UseMutationResult, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useConnection } from '@/components/solana/solana-provider'
import { ProgramAddress } from '@/constants/program-address'
import { asInstructionData, encodeInstruction, getFlashVaultAddress, u64le } from './program-helpers'
import { useSendProtocolTransaction } from './use-send-protocol-transaction'

/**
 * Flash loan program (protocol-contracts):
 *   disc 0 = flash borrow, data [0][amount u64le],
 *            accounts [user (W,S), flash vault PDA (W), system]
 *   disc 1 = fund,         data [1][amount u64le],
 *            accounts [funder (W,S), flash vault PDA (W), system]
 *
 * The vault PDA holds no data — protocol liquidity is its lamport balance.
 * Fee is 0.09% (9/10000), enforced atomically on-chain.
 */
export const FLASH_LOAN_FEE_NUM = 9n
export const FLASH_LOAN_FEE_DEN = 10_000n

/** Fee in lamports for a given borrow amount. */
export function flashLoanFee(amountLamports: bigint): bigint {
  return (amountLamports / FLASH_LOAN_FEE_DEN) * FLASH_LOAN_FEE_NUM
}

export const FLASH_VAULT_QUERY_KEY = 'flash-vault-liquidity'

/** Protocol liquidity = the flash vault PDA's lamport balance. */
export function useGetFlashVault() {
  const connection = useConnection()
  return useQuery({
    queryKey: [FLASH_VAULT_QUERY_KEY, { endpoint: connection.rpcEndpoint }],
    queryFn: async () => {
      const vault = getFlashVaultAddress()
      const info = await connection.getAccountInfo(vault)
      return {
        vault,
        liquidity: BigInt(info?.lamports ?? 0),
      }
    },
    staleTime: 10_000,
  })
}

export function useInvalidateFlashVault() {
  const queryClient = useQueryClient()
  const connection = useConnection()
  return () =>
    queryClient.invalidateQueries({
      queryKey: [FLASH_VAULT_QUERY_KEY, { endpoint: connection.rpcEndpoint }],
    })
}

/** Seeds protocol liquidity with SOL. */
export function useFundFlashVault(): UseMutationResult<
  { signature: string },
  Error,
  { amountSol: number }
> {
  const sender = useSendProtocolTransaction('FlashLoan-Fund')
  const invalidate = useInvalidateFlashVault()

  return useMutation({
    mutationKey: sender.mutationKey,
    mutationFn: async ({ amountSol }) => {
      const amountLamports = BigInt(Math.round(amountSol * LAMPORTS_PER_SOL))
      if (amountLamports <= 0n) throw new Error('Amount must be positive')

      const { signature } = await sender.mutateAsync(async (address) => [
        new TransactionInstruction({
          keys: [
            { pubkey: address, isSigner: true, isWritable: true },
            { pubkey: getFlashVaultAddress(), isSigner: false, isWritable: true },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          ],
          programId: ProgramAddress.FlashLoan,
          data: asInstructionData(encodeInstruction(1, u64le(amountLamports))),
        }),
      ])
      return { signature }
    },
    onSettled: () => void invalidate(),
  })
}

/** Zero-collateral borrow: lend + repay-with-fee in one atomic transaction. */
export function useFlashBorrow(): UseMutationResult<
  { signature: string; feeLamports: bigint },
  Error,
  { amountSol: number }
> {
  const sender = useSendProtocolTransaction('FlashLoan-Borrow')
  const invalidate = useInvalidateFlashVault()

  return useMutation({
    mutationKey: sender.mutationKey,
    mutationFn: async ({ amountSol }) => {
      const amountLamports = BigInt(Math.round(amountSol * LAMPORTS_PER_SOL))
      if (amountLamports <= 0n) throw new Error('Amount must be positive')

      const { signature } = await sender.mutateAsync(async (address: PublicKey) => [
        new TransactionInstruction({
          keys: [
            { pubkey: address, isSigner: true, isWritable: true },
            { pubkey: getFlashVaultAddress(), isSigner: false, isWritable: true },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          ],
          programId: ProgramAddress.FlashLoan,
          data: asInstructionData(encodeInstruction(0, u64le(amountLamports))),
        }),
      ])
      return { signature, feeLamports: flashLoanFee(amountLamports) }
    },
    onSettled: () => void invalidate(),
  })
}

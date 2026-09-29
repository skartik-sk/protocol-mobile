import {
  Connection,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js'
import { useConnection } from '@/components/solana/solana-provider'
import { useWalletUi } from '@/components/solana/use-wallet-ui'
import { UseMutationResult, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ProgramAddress } from '@/constants/program-address'
import {
  asInstructionData,
  encodeInstruction,
  getEscrowAddress,
  publicKeyFromBytes,
  readU64le,
  solToLamports,
  u64le,
} from './program-helpers'
import { useSendProtocolTransaction } from './use-send-protocol-transaction'

/**
 * Escrow program (protocol-contracts):
 *   disc 0 = make,   data [0][offer u64le][request u64le],
 *            accounts [maker (W,S), escrow PDA (W), system]
 *   disc 1 = take,   no data,
 *            accounts [taker (W,S), escrow PDA (W), maker (W), system]
 *   disc 2 = cancel, no data,
 *            accounts [maker (W,S), escrow PDA (W)]
 *
 * Escrow account data (48 bytes): maker(32) | offer(8) | request(8)
 */
export interface EscrowOffer {
  escrow: PublicKey
  maker: PublicKey
  /** SOL locked by the maker (lamports, excluding rent). */
  offerLamports: bigint
  /** SOL the taker must pay the maker (lamports). */
  requestLamports: bigint
}

export interface EscrowMutationResult {
  signature: string
}

export function useMakeEscrow(): UseMutationResult<EscrowMutationResult, Error, { offerSol: number; requestSol: number }> {
  const sender = useSendProtocolTransaction('Escrow-Make')
  const { account } = useWalletUi()
  const ledger = useInvalidateEscrowLedger()

  return useMutation({
    mutationKey: sender.mutationKey,
    mutationFn: async ({ offerSol, requestSol }) => {
      if (!account) throw new Error('Wallet not connected')
      const offerLamports = solToLamports(offerSol)
      const requestLamports = solToLamports(requestSol)
      if (offerLamports <= 0n || requestLamports <= 0n) throw new Error('Amounts must be positive')

      const { signature } = await sender.mutateAsync(async (address) => [
        new TransactionInstruction({
          keys: [
            { pubkey: address, isSigner: true, isWritable: true },
            {
              pubkey: getEscrowAddress(address, offerLamports, requestLamports),
              isSigner: false,
              isWritable: true,
            },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          ],
          programId: ProgramAddress.Escrow,
          data: asInstructionData(encodeInstruction(0, u64le(offerLamports), u64le(requestLamports))),
        }),
      ])
      return { signature }
    },
    onSettled: () => void ledger(),
  })
}

/** Takes an offer: taker pays `request` to the maker, receives the locked `offer`. */
export function useTakeEscrow(): UseMutationResult<EscrowMutationResult, Error, EscrowOffer> {
  const sender = useSendProtocolTransaction('Escrow-Take')
  const ledger = useInvalidateEscrowLedger()

  return useMutation({
    mutationKey: sender.mutationKey,
    mutationFn: async (offer) => {
      const { signature } = await sender.mutateAsync(async (address) => [
        new TransactionInstruction({
          keys: [
            { pubkey: address, isSigner: true, isWritable: true },
            {
              pubkey: getEscrowAddress(offer.maker, offer.offerLamports, offer.requestLamports),
              isSigner: false,
              isWritable: true,
            },
            { pubkey: offer.maker, isSigner: false, isWritable: true },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          ],
          programId: ProgramAddress.Escrow,
          data: asInstructionData(encodeInstruction(1)),
        }),
      ])
      return { signature }
    },
    onSettled: () => void ledger(),
  })
}

/** Cancels an offer the connected wallet made. */
export function useCancelEscrow(): UseMutationResult<EscrowMutationResult, Error, EscrowOffer> {
  const sender = useSendProtocolTransaction('Escrow-Cancel')
  const ledger = useInvalidateEscrowLedger()

  return useMutation({
    mutationKey: sender.mutationKey,
    mutationFn: async (offer) => {
      const { signature } = await sender.mutateAsync(async (address) => [
        new TransactionInstruction({
          keys: [
            { pubkey: address, isSigner: true, isWritable: true },
            {
              pubkey: getEscrowAddress(offer.maker, offer.offerLamports, offer.requestLamports),
              isSigner: false,
              isWritable: true,
            },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          ],
          programId: ProgramAddress.Escrow,
          data: asInstructionData(encodeInstruction(2)),
        }),
      ])
      return { signature }
    },
    onSettled: () => void ledger(),
  })
}

// ── Ledger query ────────────────────────────────────────────────────────────

async function fetchEscrowLedger(connection: Connection): Promise<EscrowOffer[]> {
  const accounts = await connection.getProgramAccounts(ProgramAddress.Escrow, {
    filters: [{ dataSize: 48 }],
    encoding: 'base64',
  })

  return accounts
    .map(({ account, pubkey }) => {
      const data = account.data
      if (typeof data === 'string') return null
      if (data.length < 48) return null
      const maker = publicKeyFromBytes(data.subarray(0, 32))
      const offerLamports = readU64le(data, 32)
      const requestLamports = readU64le(data, 40)
      return {
        escrow: pubkey,
        maker,
        offerLamports,
        requestLamports,
      } satisfies EscrowOffer
    })
    .filter((offer): offer is EscrowOffer => offer !== null)
}

export const ESCROW_LEDGER_QUERY_KEY = 'escrow-ledger'

export function useGetEscrowLedger() {
  const connection = useConnection()
  return useQuery({
    queryKey: [ESCROW_LEDGER_QUERY_KEY, { endpoint: connection.rpcEndpoint }],
    queryFn: () => fetchEscrowLedger(connection),
    staleTime: 15_000,
  })
}

export function useInvalidateEscrowLedger() {
  const queryClient = useQueryClient()
  const connection = useConnection()
  return () =>
    queryClient.invalidateQueries({
      queryKey: [ESCROW_LEDGER_QUERY_KEY, { endpoint: connection.rpcEndpoint }],
    })
}

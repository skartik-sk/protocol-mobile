import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js'
import { useConnection } from '@/components/solana/solana-provider'
import { useWalletUi } from '@/components/solana/use-wallet-ui'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { LAMPORTS_PER_SOL } from '@solana/web3.js'
import { getBalanceQueryKey } from './use-get-balance'
import { ProgramAddress } from '@/constants/program-address'
import {
  asInstructionData,
  encodeInstruction,
  getEnclaveVaultAddress,
  getVaultAddress,
  u64le,
} from './program-helpers'
import { useSendProtocolTransaction } from './use-send-protocol-transaction'

// Backward-compatible signature used by the vault screen.
export function getVaultaddress({ address }: { address: PublicKey }): PublicKey {
  return getVaultAddress(address)
}

type VaultFlavor = 'classic' | 'enclave'

/**
 * Instruction layout (protocol-contracts vault program):
 *   disc 0 = deposit (classic), 1 = withdraw (classic)
 *   disc 2 = deposit (enclave), 3 = withdraw (enclave)
 *   data: [disc][amount: u64le]
 *   accounts: [owner (W,S), vault PDA (W), system]
 */
function vaultInstruction({
  owner,
  amountLamports,
  isWithdraw,
  flavor,
}: {
  owner: PublicKey
  amountLamports: bigint
  isWithdraw: boolean
  flavor: VaultFlavor
}): TransactionInstruction {
  const vault =
    flavor === 'enclave' ? getEnclaveVaultAddress(owner) : getVaultAddress(owner)
  const discriminator = flavor === 'enclave' ? (isWithdraw ? 3 : 2) : isWithdraw ? 1 : 0

  return new TransactionInstruction({
    keys: [
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    programId: ProgramAddress.Vault,
    data: asInstructionData(encodeInstruction(discriminator, u64le(amountLamports))),
  })
}

function useVaultMutation(
  mutationKey: string,
  flavor: VaultFlavor,
  isWithdraw: boolean,
) {
  const sender = useSendProtocolTransaction(mutationKey)
  const connection = useConnection()
  const { account } = useWalletUi()
  const queryClient = useQueryClient()

  return useMutation({
    mutationKey: sender.mutationKey,
    mutationFn: async (input: { amount: number }) => {
      if (!account) throw new Error('Wallet not connected')
      const amountLamports = BigInt(Math.round(input.amount * LAMPORTS_PER_SOL))
      if (amountLamports <= 0n) throw new Error('Amount must be positive')

      const vault =
        flavor === 'enclave' ? getEnclaveVaultAddress(account.publicKey) : getVaultAddress(account.publicKey)

      const signature = await sender.mutateAsync(async (address) => [
        vaultInstruction({
          owner: address,
          amountLamports,
          isWithdraw,
          flavor,
        }),
      ])

      // Refresh the vault PDA balance too.
      await queryClient.invalidateQueries({
        queryKey: getBalanceQueryKey({ address: vault, endpoint: connection.rpcEndpoint }),
      })

      return { signature, vault }
    },
  })
}

export function useDepositVault() {
  return useVaultMutation('Deposit-Vault', 'classic', false)
}

export function useWithdrawVault() {
  return useVaultMutation('Withdraw-Vault', 'classic', true)
}

export function useDepositEnclaveVault() {
  return useVaultMutation('Deposit-Enclave-Vault', 'enclave', false)
}

export function useWithdrawEnclaveVault() {
  return useVaultMutation('Withdraw-Enclave-Vault', 'enclave', true)
}

// Kept for screens that render the vault address before any transaction.
export function getEnclaveAddress(address: PublicKey): PublicKey {
  return getEnclaveVaultAddress(address)
}

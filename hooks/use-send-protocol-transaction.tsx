import { Connection, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from '@solana/web3.js'
import { useConnection } from '@/components/solana/solana-provider'
import { useWalletUi } from '@/components/solana/use-wallet-ui'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { getBalanceQueryKey } from './use-get-balance'

/**
 * Shared signer/sender for every protocol instruction: builds a versioned
 * transaction from raw instructions, sends it through the connected wallet
 * (MWA), confirms it, and invalidates the payer's balance query.
 *
 * Returns `{ mutateAsync, mutationKey }` — `mutateAsync(build)` where `build`
 * returns the instructions to send, given the connected wallet and the
 * connection.
 */
export function useSendProtocolTransaction(mutationKey: string) {
  const connection = useConnection()
  const { signAndSendTransaction, account } = useWalletUi()
  const queryClient = useQueryClient()

  const mutation = useMutation({
    mutationKey: [mutationKey, { endpoint: connection.rpcEndpoint }],
    mutationFn: async (build: (address: PublicKey, connection: Connection) => Promise<TransactionInstruction[]>) => {
      if (!account) throw new Error('Wallet not connected')
      const address = account.publicKey

      const {
        context: { slot: minContextSlot },
        value: latestBlockhash,
      } = await connection.getLatestBlockhashAndContext()

      const instructions = await build(address, connection)
      const messageLegacy = new TransactionMessage({
        payerKey: address,
        recentBlockhash: latestBlockhash.blockhash,
        instructions,
      }).compileToLegacyMessage()
      const transaction = new VersionedTransaction(messageLegacy)

      const signature = await signAndSendTransaction(transaction, minContextSlot)
      await connection.confirmTransaction({ signature, ...latestBlockhash }, 'confirmed')

      // Refresh the payer balance after the spend.
      await queryClient.invalidateQueries({
        queryKey: getBalanceQueryKey({ address, endpoint: connection.rpcEndpoint }),
      })

      return { signature, address }
    },
  })

  return { mutateAsync: mutation.mutateAsync, mutationKey: [mutationKey, { endpoint: connection.rpcEndpoint }] as const }
}

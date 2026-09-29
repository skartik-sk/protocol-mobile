/**
 * One-time devnet setup for the AMM module: creates (or reuses) a test SPL
 * token mint, funds a recipient's associated token account, and optionally
 * initializes the AMM pool.
 *
 * Usage (from mobile/):
 *   bun scripts/setup-amm-token.ts                          # fund this keypair
 *   bun scripts/setup-amm-token.ts --recipient <PUBKEY>     # fund a phone wallet
 *   bun scripts/setup-amm-token.ts --init-pool 2 50000      # also init the pool
 *                                                          # (2 SOL + 50,000 TEST)
 *
 * The mint keypair is stored at mobile/.amm-mint.json (gitignored) so every
 * run reuses the same mint. Payer signs with ~/.config/solana/id.json.
 *
 * Pool init needs no client-side PDA signing: the AMM program creates its own
 * pool accounts via CPI (invoke_signed) — the client sends one instruction.
 */
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from '@solana/web3.js'
import {
  createAssociatedTokenAccountInstruction,
  createInitializeMintInstruction,
  createMintToInstruction,
  getAssociatedTokenAddress,
  MINT_SIZE,
  TOKEN_PROGRAM_ID,
} from '@solana/spl-token'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const CLUSTER = process.env.CLUSTER_URL || 'https://api.devnet.solana.com'
const MINT_KEYPAIR_PATH = join(import.meta.dir, '..', '.amm-mint.json')
const DECIMALS = 6
const MINT_AMOUNT = 100_000 // whole TEST tokens per run

const AMM_PROGRAM_ID = new PublicKey('FhyHNShbzZiAx3AENWsjjtmJYfnfgiFggoj5xWDoez5G')

function u64le(value) {
  const buffer = new ArrayBuffer(8)
  new DataView(buffer).setBigUint64(0, value, true)
  return new Uint8Array(buffer)
}

function asciiSeed(text) {
  return Buffer.from(text, 'ascii')
}

async function main() {
  const args = process.argv.slice(2)
  const recipientIdx = args.indexOf('--recipient')
  const recipient = recipientIdx >= 0 ? new PublicKey(args[recipientIdx + 1]) : null
  const initIdx = args.indexOf('--init-pool')
  const initPool =
    initIdx >= 0 ? { sol: Number(args[initIdx + 1]), token: Number(args[initIdx + 2]) } : null

  const payer = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(readFileSync(join(homedir(), '.config/solana/id.json'), 'utf8'))),
  )
  const connection = new Connection(CLUSTER, 'confirmed')
  console.log(`Payer:   ${payer.publicKey.toBase58()}`)
  console.log(`Balance: ${(await connection.getBalance(payer.publicKey)) / LAMPORTS_PER_SOL} SOL`)

  // 1. Mint (created once, reused across runs).
  let mint
  if (existsSync(MINT_KEYPAIR_PATH)) {
    mint = Keypair.fromSecretKey(
      Uint8Array.from(JSON.parse(readFileSync(MINT_KEYPAIR_PATH, 'utf8'))),
    )
    console.log(`Mint (existing): ${mint.publicKey.toBase58()}`)
  } else {
    mint = Keypair.generate()
    writeFileSync(MINT_KEYPAIR_PATH, JSON.stringify(Array.from(mint.secretKey)))
    console.log(`Mint (new): ${mint.publicKey.toBase58()} — saved to .amm-mint.json`)

    const firstHolder = recipient ?? payer.publicKey
    const ata = await getAssociatedTokenAddress(mint.publicKey, firstHolder)
    const tx = new Transaction().add(
      SystemProgram.createAccount({
        fromPubkey: payer.publicKey,
        newAccountPubkey: mint.publicKey,
        space: MINT_SIZE,
        lamports: await connection.getMinimumBalanceForRentExemption(MINT_SIZE),
        programId: TOKEN_PROGRAM_ID,
      }),
      createInitializeMintInstruction(mint.publicKey, DECIMALS, payer.publicKey, payer.publicKey),
      createAssociatedTokenAccountInstruction(payer.publicKey, ata, firstHolder, mint.publicKey),
      createMintToInstruction(mint.publicKey, ata, payer.publicKey, BigInt(MINT_AMOUNT) * 1_000_000n),
    )
    const signature = await sendAndConfirmTransaction(connection, tx, [payer, mint])
    console.log(`Mint created + ${MINT_AMOUNT} TEST → ${firstHolder.toBase58()}: ${signature}`)
  }

  // 2. Fund the recipient's ATA on later runs.
  const target = recipient ?? payer.publicKey
  const ata = await getAssociatedTokenAddress(mint.publicKey, target)
  if (!(await connection.getAccountInfo(ata))) {
    const tx = new Transaction().add(
      createAssociatedTokenAccountInstruction(payer.publicKey, ata, target, mint.publicKey),
      createMintToInstruction(mint.publicKey, ata, payer.publicKey, BigInt(MINT_AMOUNT) * 1_000_000n),
    )
    const signature = await sendAndConfirmTransaction(connection, tx, [payer])
    console.log(`ATA created for ${target.toBase58()} + ${MINT_AMOUNT} TEST: ${signature}`)
  } else {
    console.log(`ATA exists for ${target.toBase58()} (balance untouched)`)
  }

  // 3. Optional: initialize the AMM pool (one-time, first caller wins).
  if (initPool) {
    const [pool] = PublicKey.findProgramAddressSync([asciiSeed('pool')], AMM_PROGRAM_ID)
    const [poolToken] = PublicKey.findProgramAddressSync([asciiSeed('pool_token')], AMM_PROGRAM_ID)
    if (await connection.getAccountInfo(pool)) {
      console.log('Pool already initialized — skipping')
      return
    }
    const authorityAta = await getAssociatedTokenAddress(mint.publicKey, payer.publicKey)
    if (!(await connection.getAccountInfo(authorityAta))) {
      throw new Error('Payer has no TEST token account — run without --init-pool first')
    }

    const initSol = BigInt(Math.round(initPool.sol * LAMPORTS_PER_SOL))
    const initToken = BigInt(Math.round(initPool.token * 1_000_000))

    const tx = new Transaction().add(
      new TransactionInstruction({
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: pool, isSigner: false, isWritable: true },
          { pubkey: poolToken, isSigner: false, isWritable: true },
          // Writable: the program CPIs a token Transfer with this as source.
          { pubkey: authorityAta, isSigner: false, isWritable: true },
          { pubkey: mint.publicKey, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        programId: AMM_PROGRAM_ID,
        // init: disc 0 + init_sol u64le + init_token u64le
        data: Buffer.concat([Buffer.from([0]), u64le(initSol), u64le(initToken)]),
      }),
    )
    const signature = await sendAndConfirmTransaction(connection, tx, [payer])
    console.log(`Pool initialized with ${initPool.sol} SOL + ${initPool.token} TEST: ${signature}`)
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

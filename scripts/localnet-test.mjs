/**
 * End-to-end smoke test for all four protocol programs against a local
 * solana-test-validator (programs loaded via --bpf-program).
 *
 * Usage:
 *   1. solana-test-validator --reset \
 *        --bpf-program <vault-id> target/deploy/vault.so (etc.)
 *   2. bun scripts/localnet-test.mjs
 *
 * Payer is ~/.config/solana/id.json (preloaded with SOL on localnet).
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
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountInstruction,
  createInitializeMintInstruction,
  createMintToInstruction,
} from '@solana/spl-token'

const CLUSTER = process.env.CLUSTER_URL || 'http://127.0.0.1:8899'
const Vault = new PublicKey('9dweYiSFqQfkaHUKP1wgFixH8FHSjvs6yrkfRqK4Hhi')
const Escrow = new PublicKey('83w8xSD3x8XSUdhZMbxDHobbjqpJSLqGDPn2UFtksdPy')
const Amm = new PublicKey('FhyHNShbzZiAx3AENWsjjtmJYfnfgiFggoj5xWDoez5G')
const FlashLoan = new PublicKey('3hnBhQ8NcPBa8YwPuD42edV7Ndmj9PWjbidX6GVUHsmV')
const TOKEN_ID = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')

const u64le = (v) => { const b = new ArrayBuffer(8); new DataView(b).setBigUint64(0, v, true); return new Uint8Array(b) }
const seed = (t) => Buffer.from(t, 'ascii')
const pda = (seeds, program) => PublicKey.findProgramAddressSync(seeds, program)[0]
const data = (disc, ...args) => Buffer.concat([Buffer.from([disc]), ...args])

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) { passed++; console.log(`  PASS  ${name}`) }
  else { failed++; console.log(`  FAIL  ${name}  ${detail}`) }
}

async function send(connection, payer, instructions, extraSigners = []) {
  const tx = new Transaction().add(...instructions)
  return sendAndConfirmTransaction(connection, tx, [payer, ...extraSigners])
}

async function main() {
  const connection = new Connection(CLUSTER, 'processed')
  const payer = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(readFileSync(join(homedir(), '.config/solana/id.json'), 'utf8'))),
  )
  console.log(`Payer: ${payer.publicKey.toBase58()} @ ${CLUSTER}\n`)

  // ── 1. Vault: deposit / withdraw, classic + enclave ──────────────────────
  console.log('vault:')
  {
    // Deposits/withdrawals are plain system transfers — balances are checked
    // as deltas so the test is idempotent across runs (leftover state OK).
    const vault = pda([seed('vault'), payer.publicKey.toBytes()], Vault)
    const vaultKeys = [
      { pubkey: payer.publicKey, isSigner: true, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ]

    const vaultBefore = BigInt(await connection.getBalance(vault))
    await send(connection, payer, [new TransactionInstruction({
      keys: vaultKeys, programId: Vault, data: data(0, u64le(100_000_000n)),
    })])
    const afterDeposit = BigInt(await connection.getBalance(vault))
    check('deposit 0.1 SOL', afterDeposit - vaultBefore === 100_000_000n,
      `delta=${afterDeposit - vaultBefore}`)

    await send(connection, payer, [new TransactionInstruction({
      keys: vaultKeys, programId: Vault, data: data(1, u64le(40_000_000n)),
    })])
    check('withdraw 0.04 SOL',
      BigInt(await connection.getBalance(vault)) === afterDeposit - 40_000_000n)

    const enclave = pda([seed('enclave'), payer.publicKey.toBytes()], Vault)
    const enclaveBefore = BigInt(await connection.getBalance(enclave))
    await send(connection, payer, [new TransactionInstruction({
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: enclave, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      programId: Vault,
      data: data(2, u64le(10_000_000n)),
    })])
    const enclaveAfter = BigInt(await connection.getBalance(enclave))
    check('enclave deposit 0.01 SOL', enclaveAfter - enclaveBefore === 10_000_000n,
      `delta=${enclaveAfter - enclaveBefore}`)

    // Drain the full balance — a zero-lamport PDA is deleted by the runtime.
    await send(connection, payer, [new TransactionInstruction({
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: enclave, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      programId: Vault,
      data: data(3, u64le(enclaveAfter)),
    })])
    check('enclave withdraw all (PDA closes)',
      BigInt(await connection.getBalance(enclave)) === 0n)
  }

  // ── 2. Escrow: make / take / cancel ──────────────────────────────────────
  console.log('escrow:')
  {
    const taker = Keypair.generate()
    await connection.requestAirdrop(taker.publicKey, LAMPORTS_PER_SOL)
    await new Promise((r) => setTimeout(r, 500))

    const escrow1 = pda([seed('escrow'), payer.publicKey.toBytes(), u64le(100_000_000n), u64le(50_000_000n)], Escrow)
    await send(connection, payer, [new TransactionInstruction({
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: escrow1, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      programId: Escrow,
      data: data(0, u64le(100_000_000n), u64le(50_000_000n)),
    })])
    const escrowInfo = await connection.getAccountInfo(escrow1)
    check('make: account created, data written',
      escrowInfo !== null &&
      escrowInfo.data.length === 48 &&
      escrowInfo.data.subarray(0, 32).equals(payer.publicKey.toBytes()) &&
      new DataView(escrowInfo.data.buffer, 32, 8).getBigUint64(0, true) === 100_000_000n)

    const takerBefore = BigInt(await connection.getBalance(taker.publicKey))
    await send(connection, taker, [new TransactionInstruction({
      keys: [
        { pubkey: taker.publicKey, isSigner: true, isWritable: true },
        { pubkey: escrow1, isSigner: false, isWritable: true },
        { pubkey: payer.publicKey, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      programId: Escrow,
      data: data(1),
    })])
    check('take: escrow closed', BigInt(await connection.getBalance(escrow1)) === 0n)
    check('take: taker received offer − request − fee',
      BigInt(await connection.getBalance(taker.publicKey)) > takerBefore + 100_000_000n - 50_000_000n - 10_000n)

    const escrow2 = pda([seed('escrow'), payer.publicKey.toBytes(), u64le(70_000_000n), u64le(70_000_000n)], Escrow)
    await send(connection, payer, [new TransactionInstruction({
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: escrow2, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      programId: Escrow,
      data: data(0, u64le(70_000_000n), u64le(70_000_000n)),
    })])
    const payerBefore = BigInt(await connection.getBalance(payer.publicKey))
    await send(connection, payer, [new TransactionInstruction({
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: escrow2, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      programId: Escrow,
      data: data(2),
    })])
    check('cancel: funds returned, escrow closed',
      BigInt(await connection.getBalance(escrow2)) === 0n &&
      BigInt(await connection.getBalance(payer.publicKey)) > payerBefore + 70_000_000n - 10_000n)
  }

  // ── 3. AMM: init + both swap directions ──────────────────────────────────
  console.log('amm:')
  {
    // Reuse the setup script's mint when it exists on this cluster; else
    // create a fresh one (mint + payer ATA + 500,000 TEST).
    let mint
    const mintPath = join(import.meta.dir, '..', '.amm-mint.json')
    const pool = pda([seed('pool')], Amm)
    const poolToken = pda([seed('pool_token')], Amm)
    if ((await connection.getAccountInfo(pool)) === null) {
      if (readMintExists(mintPath)) {
        mint = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(mintPath, 'utf8'))))
      } else {
        mint = Keypair.generate()
      }
      if ((await connection.getAccountInfo(mint.publicKey)) === null) {
        const ata = getAssociatedTokenAddressSync(mint.publicKey, payer.publicKey)
        await send(connection, payer, [
          SystemProgram.createAccount({
            fromPubkey: payer.publicKey, newAccountPubkey: mint.publicKey,
            space: 82, lamports: await connection.getMinimumBalanceForRentExemption(82),
            programId: TOKEN_ID,
          }),
          createInitializeMintInstruction(mint.publicKey, 6, payer.publicKey, payer.publicKey),
          createAssociatedTokenAccountInstruction(payer.publicKey, ata, payer.publicKey, mint.publicKey),
          createMintToInstruction(mint.publicKey, ata, payer.publicKey, 500_000_000_000n),
        ], [mint])
        console.log(`  (test mint created: ${mint.publicKey.toBase58()})`)
      }
    }

    if ((await connection.getAccountInfo(pool)) === null) {
      const authorityAta = getAssociatedTokenAddressSync(mint.publicKey, payer.publicKey)
      await send(connection, payer, [new TransactionInstruction({
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: pool, isSigner: false, isWritable: true },
          { pubkey: poolToken, isSigner: false, isWritable: true },
          // Writable: the program CPIs a token Transfer with this as source.
          { pubkey: authorityAta, isSigner: false, isWritable: true },
          { pubkey: mint.publicKey, isSigner: false, isWritable: false },
          { pubkey: TOKEN_ID, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        programId: Amm,
        data: data(0, u64le(2_000_000_000n), u64le(50_000_000_000n)), // 2 SOL + 50,000 TEST
      })])
    }
    const poolInfo = await connection.getAccountInfo(pool)
    check('init: pool state written',
      poolInfo !== null && poolInfo.data.length === 73 &&
      poolInfo.data.subarray(32, 64).equals(mint.publicKey.toBytes()))
    check('init: sol reserve = 2 SOL', BigInt(await connection.getBalance(pool)) >= 2_000_000_000n)

    const userAta = getAssociatedTokenAddressSync(mint.publicKey, payer.publicKey)
    const tokensBefore = tokenAmount(await connection.getAccountInfo(userAta))

    // SOL → TEST: 0.1 SOL in, expect out = 50000e6*0.1e9*997 / (2e9*1000 + 0.1e9*997)
    await send(connection, payer, [new TransactionInstruction({
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: userAta, isSigner: false, isWritable: true },
        { pubkey: pool, isSigner: false, isWritable: true },
        { pubkey: poolToken, isSigner: false, isWritable: true },
        { pubkey: mint.publicKey, isSigner: false, isWritable: false },
        { pubkey: TOKEN_ID, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      programId: Amm,
      data: data(1, u64le(100_000_000n), u64le(1n), Buffer.from([0])),
    })])
    const tokensAfter = tokenAmount(await connection.getAccountInfo(userAta))
    const expectedOut = 50_000_000_000n * 100_000_000n * 997n / (2_000_000_000n * 1000n + 100_000_000n * 997n)
    check('swap SOL→TEST pays 997/1000 CP price', tokensAfter - tokensBefore === expectedOut,
      `got ${tokensAfter - tokensBefore}, want ${expectedOut}`)

    // TEST → SOL: swap 1 TEST back; reserves are now
    // sol 2.1 SOL, token 50000 TEST − expectedOut.
    const solBefore = BigInt(await connection.getBalance(payer.publicKey))
    await send(connection, payer, [new TransactionInstruction({
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: userAta, isSigner: false, isWritable: true },
        { pubkey: pool, isSigner: false, isWritable: true },
        { pubkey: poolToken, isSigner: false, isWritable: true },
        { pubkey: mint.publicKey, isSigner: false, isWritable: false },
        { pubkey: TOKEN_ID, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      programId: Amm,
      data: data(1, u64le(1_000_000n), u64le(1n), Buffer.from([1])),
    })])
    const expectedSolOut = 2_100_000_000n * 1_000_000n * 997n /
      ((50_000_000_000n - expectedOut) * 1000n + 1_000_000n * 997n)
    // The payer also spends the 5,000-lamport tx fee on this transaction.
    const solDelta = BigInt(await connection.getBalance(payer.publicKey)) - solBefore
    check('swap TEST→SOL pays exact CP price', solDelta === expectedSolOut - 5_000n,
      `got ${solDelta}, want ${expectedSolOut} − 5000 fee`)
  }

  // ── 4. Flash loan: fund + borrow/repay netting ───────────────────────────
  console.log('flash-loan:')
  {
    const flashVault = pda([seed('flash_vault')], FlashLoan)
    const flashBefore = BigInt(await connection.getBalance(flashVault))
    await send(connection, payer, [new TransactionInstruction({
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: flashVault, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      programId: FlashLoan,
      data: data(1, u64le(1_000_000_000n)),
    })])
    check('fund 1 SOL',
      BigInt(await connection.getBalance(flashVault)) - flashBefore === 1_000_000_000n)

    const before = BigInt(await connection.getBalance(flashVault))
    await send(connection, payer, [new TransactionInstruction({
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: flashVault, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      programId: FlashLoan,
      data: data(0, u64le(500_000_000n)),
    })])
    // 0.5 SOL borrowed and repaid + 0.09% fee (450,000 lamports)
    check('flash borrow nets out, fee kept (450k lamports)',
      BigInt(await connection.getBalance(flashVault)) === before + 450_000n)
  }

  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed > 0 ? 1 : 0)
}

function tokenAmount(accountInfo) {
  if (!accountInfo) return 0n
  return new DataView(accountInfo.data.buffer, accountInfo.data.byteOffset).getBigUint64(64, true)
}

function readMintExists(path) {
  try { readFileSync(path); return true } catch { return false }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

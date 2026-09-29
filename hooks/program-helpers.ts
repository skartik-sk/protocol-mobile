import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  ProgramAddress,
  PublicKey,
  TOKEN_PROGRAM_ID,
} from '@/constants/program-address'

/**
 * Raw instruction encoding for the protocol-contracts programs.
 *
 * All four programs use the same wire format: a 1-byte discriminator
 * followed by little-endian u64 arguments (plus a trailing u8 for the AMM
 * swap direction). Seeds are ASCII byte strings. No Anchor, no IDL.
 */

/** ASCII bytes of a string, for PDA seeds. */
export function asciiSeed(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) {
    bytes[i] = text.charCodeAt(i)
  }
  return bytes
}

/** u64 little-endian bytes (bigint in, bigint out). */
export function u64le(value: bigint): Uint8Array {
  const buffer = new ArrayBuffer(8)
  new DataView(buffer).setBigUint64(0, value, true)
  return new Uint8Array(buffer)
}

/** Reads a little-endian u64 out of raw account data (web3.js hands back Buffer). */
export function readU64le(bytes: Uint8Array | Buffer, offset: number): bigint {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(offset, true)
}

/** PublicKey from raw account data, copying into a plain Uint8Array. */
export function publicKeyFromBytes(bytes: Uint8Array | Buffer): PublicKey {
  return new PublicKey(new Uint8Array(bytes))
}

/** web3.js types instruction data as Buffer; at runtime a Uint8Array is fine. */
export function asInstructionData(bytes: Uint8Array): Buffer {
  return bytes as unknown as Buffer
}

/** Packs a discriminator plus any number of byte arguments. */
export function encodeInstruction(discriminator: number, ...args: Uint8Array[]): Uint8Array {
  const total = 1 + args.reduce((sum, arg) => sum + arg.length, 0)
  const out = new Uint8Array(total)
  out[0] = discriminator
  let offset = 1
  for (const arg of args) {
    out.set(arg, offset)
    offset += arg.length
  }
  return out
}

/** SOL amount → lamports. Accepts fractional SOL. */
export function solToLamports(sol: number): bigint {
  return BigInt(Math.round(sol * 1_000_000_000))
}

/** Lamports → SOL string, trimmed. */
export function lamportsToSol(lamports: number | bigint): string {
  const sol = Number(lamports) / 1_000_000_000
  return sol.toLocaleString('en-US', { maximumFractionDigits: 4 })
}

// ── PDAs ────────────────────────────────────────────────────────────────────

/** Classic vault PDA: seeds `["vault", owner]`. */
export function getVaultAddress(owner: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([asciiSeed('vault'), owner.toBytes()], ProgramAddress.Vault)[0]
}

/** Enclave vault PDA: seeds `["enclave", owner]`. */
export function getEnclaveVaultAddress(owner: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([asciiSeed('enclave'), owner.toBytes()], ProgramAddress.Vault)[0]
}

/** Escrow offer PDA: seeds `["escrow", maker, offer_le, request_le]`. */
export function getEscrowAddress(maker: PublicKey, offerLamports: bigint, requestLamports: bigint): PublicKey {
  return PublicKey.findProgramAddressSync(
    [asciiSeed('escrow'), maker.toBytes(), u64le(offerLamports), u64le(requestLamports)],
    ProgramAddress.Escrow,
  )[0]
}

/** Global AMM pool PDA: seeds `["pool"]`. */
export function getPoolAddress(): PublicKey {
  return PublicKey.findProgramAddressSync([asciiSeed('pool')], ProgramAddress.Amm)[0]
}

/** Pool token reserve PDA: seeds `["pool_token"]`. */
export function getPoolTokenAddress(): PublicKey {
  return PublicKey.findProgramAddressSync([asciiSeed('pool_token')], ProgramAddress.Amm)[0]
}

/** Flash loan vault PDA: seeds `["flash_vault"]`. */
export function getFlashVaultAddress(): PublicKey {
  return PublicKey.findProgramAddressSync([asciiSeed('flash_vault')], ProgramAddress.FlashLoan)[0]
}

/** Associated token account, derived manually (no spl-token dependency). */
export function getAssociatedTokenAddress(owner: PublicKey, mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [owner.toBytes(), TOKEN_PROGRAM_ID.toBytes(), mint.toBytes()],
    ASSOCIATED_TOKEN_PROGRAM_ID,
  )[0]
}

// ── AMM pricing (mirrors the on-chain u128 math) ────────────────────────────

export const AMM_FEE_NUM = 997n
export const AMM_FEE_DEN = 1000n

/** Constant-product output with 0.3% fee, in raw amounts (lamports / base units). */
export function getAmmOut(amountIn: bigint, reserveIn: bigint, reserveOut: bigint): bigint {
  const inWithFee = amountIn * AMM_FEE_NUM
  const numerator = reserveOut * inWithFee
  const denominator = reserveIn * AMM_FEE_DEN + inWithFee
  if (denominator === 0n) return 0n
  return numerator / denominator
}

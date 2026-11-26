import { createHash, randomBytes } from "node:crypto";
import argon2 from "argon2";

export const hashPassword = (p: string): Promise<string> => argon2.hash(p, { type: argon2.argon2id });

export async function verifyPassword(hash: string, p: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, p);
  } catch {
    return false;
  }
}

export const nuevoToken = (): string => randomBytes(32).toString("base64url");
export const hashToken = (t: string): string => createHash("sha256").update(t).digest("hex");

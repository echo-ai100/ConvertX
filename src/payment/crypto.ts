import { createDecipheriv, createSign, createVerify } from "node:crypto";

export function rsaSignSha256(message: string, privateKeyPem: string): string {
  const signer = createSign("RSA-SHA256");
  signer.update(message, "utf8");
  signer.end();
  return signer.sign(privateKeyPem, "base64");
}

export function rsaVerifySha256(
  message: string,
  signatureB64: string,
  publicKeyPem: string,
): boolean {
  try {
    const verifier = createVerify("RSA-SHA256");
    verifier.update(message, "utf8");
    verifier.end();
    return verifier.verify(publicKeyPem, signatureB64, "base64");
  } catch {
    return false;
  }
}

// WeChat APIv3: resource.ciphertext 是 AES-256-GCM,末 16 字节为 auth tag
export function aesGcmDecrypt(
  keyUtf8: string,
  nonce: string,
  associatedData: string,
  ciphertextB64: string,
): string {
  const data = Buffer.from(ciphertextB64, "base64");
  const authTag = data.subarray(data.length - 16);
  const body = data.subarray(0, data.length - 16);
  const decipher = createDecipheriv(
    "aes-256-gcm",
    Buffer.from(keyUtf8, "utf8"),
    Buffer.from(nonce, "utf8"),
  );
  decipher.setAAD(Buffer.from(associatedData, "utf8"));
  decipher.setAuthTag(authTag);
  return decipher.update(body) + decipher.final("utf8");
}

// 支付宝待签名串:按参数名 ASCII 升序,跳过空值、sign、sign_type
export function buildAlipaySignContent(params: Record<string, string>): string {
  return Object.keys(params)
    .filter((k) => k !== "sign" && k !== "sign_type" && params[k] !== "" && params[k] != null)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
}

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

// 支付宝服务端 API(如 alipay.trade.query)响应验签规则:签名串不是把响应体重新
// JSON.stringify 得到的副本(键顺序/转义可能与支付宝原文不同,导致验签必然失败),
// 而是响应体原始文本中 `"<nodeKey>":{...}` 这一段值部分的原样字节,取自左花括号到与之匹配
// 的右花括号(含)。这里手写一个支持字符串内转义的括号匹配器来提取该原始子串。
export function extractSignedJsonNode(rawText: string, nodeKey: string): string | null {
  const marker = `"${nodeKey}"`;
  const keyIndex = rawText.indexOf(marker);
  if (keyIndex === -1) {
    return null;
  }

  let i = keyIndex + marker.length;
  while (
    i < rawText.length &&
    (rawText[i] === " " ||
      rawText[i] === "\t" ||
      rawText[i] === "\n" ||
      rawText[i] === "\r" ||
      rawText[i] === ":")
  ) {
    i++;
  }
  if (rawText[i] !== "{") {
    return null;
  }

  const start = i;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (; i < rawText.length; i++) {
    const ch = rawText[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return rawText.slice(start, i + 1);
      }
    }
  }
  return null;
}

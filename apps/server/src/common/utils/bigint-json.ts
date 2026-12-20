/**
 * Prisma 的 BigInt 字段（如 Book.fileSize）默认无法被 JSON.stringify
 * 序列化，未显式转换时接口会抛 "Do not know how to serialize a BigInt"
 * 返回 500。业务层仍应显式转 number，这里作为全局兜底避免同类问题。
 */
export function installBigIntJsonSerialization(): void {
  (BigInt.prototype as unknown as { toJSON: (this: bigint) => number }).toJSON =
    function () {
      return Number(this);
    };
}

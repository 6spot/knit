import { createHash } from "node:crypto";
import { isAbsolute, posix } from "node:path";
import { compile, type JsonSchema, type Static, type ValidationError } from "@earendil-works/pi-schema";

/** 字节指纹：sha256 hex；用于原子写预期版本与快照对照。 */
export function sha256Bytes(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function sha256Text(text: string): string {
  return sha256Bytes(Buffer.from(text, "utf8"));
}

type SchemaValidator = ReturnType<typeof compile>;

/** 同一 schema 对象只编译一次；动态传入的 schema 也走同一入口。 */
const validators = new WeakMap<object, SchemaValidator>();

function validatorFor(schema: JsonSchema): SchemaValidator {
  if (typeof schema === "boolean") return compile(schema);
  const existing = validators.get(schema);
  if (existing !== undefined) return existing;
  const created = compile(schema);
  validators.set(schema, created);
  return created;
}

/** JSON Schema 接受性校验；不改变传入值。 */
export function checkSchema<S extends JsonSchema>(schema: S, value: unknown): value is Static<S> {
  return validatorFor(schema).check(value);
}

/** 校验失败原因；路径为 JSON Pointer（根为空串），仅用于诊断。 */
export function schemaErrors(schema: JsonSchema, value: unknown): readonly ValidationError[] {
  return validatorFor(schema).errors(value);
}

/** 结构不对的地方，一处一句话，句子里带着出问题的字段。 */
export function schemaProblems(schema: JsonSchema, value: unknown): string[] {
  return schemaErrors(schema, value).map((error) => {
    const field = error.path.slice(1);
    if (field === "") return `应当是一组字段：${error.message}`;
    if (error.keyword === "required") return `缺少字段 ${field}`;
    if (error.keyword === "additionalProperties") return `多了字段 ${field}`;
    return `字段 ${field} 的值不对：${error.message}`;
  });
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseJson(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch (error) {
    if (error instanceof SyntaxError) return error;
    throw error;
  }
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isNonEmptyStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string" && item !== "");
}

/**
 * 项目内的相对路径规整后的写法：用 `/` 分隔，去掉开头的 `./`。
 * 绝对路径和跑出项目根的路径返回 null。只看写法，不看文件在不在。
 */
export function projectRelative(path: string): string | null {
  if (path === "" || path.includes("\0") || isAbsolute(path)) return null;
  const normalized = posix.normalize(path);
  return normalized === ".." || normalized.startsWith("../") ? null : normalized;
}

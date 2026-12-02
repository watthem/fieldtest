/**
 * @fieldtest/schema: define a shape once, get a Standard Schema validator and a JSON Schema
 * (2020-12) document from the same definition. Shape only (types, ranges, patterns, enums,
 * required keys); rules that span fields stay in your code. No dependencies.
 */

// The Standard Schema V1 interface, copied from https://standardschema.dev/ as the spec recommends.
export interface StandardSchemaV1<Input = unknown, Output = Input> {
	readonly "~standard": {
		readonly version: 1;
		readonly vendor: string;
		readonly validate: (value: unknown) => { readonly value: Output; readonly issues?: undefined } | { readonly issues: ReadonlyArray<{ readonly message: string; readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> }> };
		readonly types?: { readonly input: Input; readonly output: Output } | undefined;
	};
}

export type Node =
	| { k: "string"; pattern?: string; enum?: readonly string[]; minLength?: number; maxLength?: number; doc?: string }
	| { k: "number"; integer: boolean; min?: number; max?: number; doc?: string }
	| { k: "boolean"; doc?: string }
	| { k: "null" }
	| { k: "const"; value: string | number | boolean }
	| { k: "unknown"; doc?: string }
	| { k: "optional"; of: Node }
	| { k: "array"; items: Node; minItems?: number; maxItems?: number; doc?: string }
	| { k: "union"; of: readonly Node[]; doc?: string }
	| { k: "object"; props: Readonly<Record<string, Node>>; additional: boolean | Node; doc?: string };

export interface Schema<T = unknown> extends StandardSchemaV1<unknown, T> {
	readonly node: Node;
	/** A copy of this schema with a description (becomes `description` in JSON Schema). */
	describe(doc: string): Schema<T>;
}

export type Infer<S> = S extends Schema<infer T> ? T : never;

const make = <T>(node: Node): Schema<T> => ({
	node,
	describe: (doc) => make<T>({ ...node, doc } as Node),
	"~standard": {
		version: 1,
		vendor: "fieldtest",
		validate(value) {
			const issues: { message: string; path: PropertyKey[] }[] = [];
			walk(node, value, [], issues);
			return issues.length ? { issues } : { value: value as T };
		},
	},
});

// ─── Builders ───────────────────────────────────────────────────────────────

type Str = { pattern?: RegExp; minLength?: number; maxLength?: number };
function string(o?: Str): Schema<string>;
function string<const E extends readonly [string, ...string[]]>(o: Str & { enum: E }): Schema<E[number]>;
function string(o: Str & { enum?: readonly string[] } = {}): Schema<string> {
	return make({ k: "string", pattern: o.pattern?.source, enum: o.enum, minLength: o.minLength, maxLength: o.maxLength });
}

const number = (o: { min?: number; max?: number } = {}): Schema<number> => make({ k: "number", integer: false, ...o });
const integer = (o: { min?: number; max?: number } = {}): Schema<number> => make({ k: "number", integer: true, ...o });
const boolean = (): Schema<boolean> => make({ k: "boolean" });
const nul = (): Schema<null> => make({ k: "null" });
const literal = <const V extends string | number | boolean>(value: V): Schema<V> => make({ k: "const", value });
const unknown = (): Schema<unknown> => make({ k: "unknown" });
const array = <T>(items: Schema<T>, o: { minItems?: number; maxItems?: number } = {}): Schema<T[]> => make({ k: "array", items: items.node, ...o });
const union = <const S extends readonly Schema<any>[]>(...of: S): Schema<Infer<S[number]>> => make({ k: "union", of: of.map((s) => s.node) });
const nullable = <T>(s: Schema<T>): Schema<T | null> => make({ k: "union", of: [s.node, { k: "null" }] });
/** Marks an object key as not required. Only meaningful as a property of `object`. */
const optional = <T>(s: Schema<T>): Schema<T | undefined> => make({ k: "optional", of: s.node });
/** An object whose values all share one shape (string keys, no fixed names). */
const record = <T>(values: Schema<T>): Schema<Record<string, T>> => make({ k: "object", props: {}, additional: values.node });

type Shape = Record<string, Schema<any>>;
type OptionalKeys<P extends Shape> = { [K in keyof P]: undefined extends Infer<P[K]> ? K : never }[keyof P];
type Out<P extends Shape> = { [K in Exclude<keyof P, OptionalKeys<P>>]: Infer<P[K]> } & { [K in OptionalKeys<P>]?: Exclude<Infer<P[K]>, undefined> };
type Flat<T> = { [K in keyof T]: T[K] } & {};

/** Keys wrapped in `optional(...)` may be absent; every other key is required. Extra keys are rejected unless `additional: true`. */
const object = <P extends Shape>(props: P, o: { additional?: boolean } = {}): Schema<Flat<Out<P>>> =>
	make({ k: "object", props: Object.fromEntries(Object.entries(props).map(([k, v]) => [k, v.node])), additional: o.additional ?? false });

export const s = { string, number, integer, boolean, null: nul, literal, unknown, array, union, nullable, optional, record, object };

// ─── JSON Schema 2020-12 ────────────────────────────────────────────────────

type Json = Record<string, unknown>;
const d = (n: { doc?: string }): Json => (n.doc ? { description: n.doc } : {});

function emit(n: Node): Json {
	switch (n.k) {
		case "string":
			return { type: "string", ...(n.enum ? { enum: [...n.enum] } : {}), ...(n.pattern ? { pattern: n.pattern } : {}), ...(n.minLength !== undefined ? { minLength: n.minLength } : {}), ...(n.maxLength !== undefined ? { maxLength: n.maxLength } : {}), ...d(n) };
		case "number":
			return { type: n.integer ? "integer" : "number", ...(n.min !== undefined ? { minimum: n.min } : {}), ...(n.max !== undefined ? { maximum: n.max } : {}), ...d(n) };
		case "boolean":
			return { type: "boolean", ...d(n) };
		case "null":
			return { type: "null" };
		case "const":
			return { const: n.value };
		case "unknown":
			return d(n);
		case "optional":
			return emit(n.of);
		case "array":
			return { type: "array", items: emit(n.items), ...(n.minItems !== undefined ? { minItems: n.minItems } : {}), ...(n.maxItems !== undefined ? { maxItems: n.maxItems } : {}), ...d(n) };
		case "union":
			return { anyOf: n.of.map(emit), ...d(n) };
		case "object": {
			const keys = Object.keys(n.props);
			const required = keys.filter((k) => n.props[k].k !== "optional");
			return {
				type: "object",
				...(keys.length ? { properties: Object.fromEntries(keys.map((k) => [k, emit(n.props[k])])) } : {}),
				...(required.length ? { required } : {}),
				additionalProperties: typeof n.additional === "boolean" ? n.additional : emit(n.additional),
				...d(n),
			};
		}
	}
}

/** The JSON Schema (2020-12) for a schema. Pass `{ $id, title }` to name the document. */
export function toJsonSchema(schema: Schema<any>, o: { $id?: string; title?: string } = {}): Json {
	return { $schema: "https://json-schema.org/draft/2020-12/schema", ...(o.$id ? { $id: o.$id } : {}), ...(o.title ? { title: o.title } : {}), ...emit(schema.node) };
}

// ─── Validation ─────────────────────────────────────────────────────────────

type Issue = { message: string; path: PropertyKey[] };
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const kind = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

/** Does `v` have the JSON type this node expects? Used to pick the union branch whose issues are worth reporting. */
const typeFits = (n: Node, v: unknown): boolean => {
	switch (n.k) {
		case "string": return typeof v === "string";
		case "number": return typeof v === "number";
		case "boolean": return typeof v === "boolean";
		case "null": return v === null;
		case "const": return v === n.value;
		case "array": return Array.isArray(v);
		case "object": return isObject(v);
		case "optional": return v === undefined || typeFits(n.of, v);
		case "union": return n.of.some((b) => typeFits(b, v));
		case "unknown": return true;
	}
};

function walk(n: Node, v: unknown, path: PropertyKey[], out: Issue[]): void {
	const bad = (message: string) => void out.push({ message, path: [...path] });
	switch (n.k) {
		case "string":
			if (typeof v !== "string") return bad(`must be a string, got ${kind(v)}`);
			if (n.enum && !n.enum.includes(v)) return bad(`must be one of ${n.enum.map((e) => JSON.stringify(e)).join(", ")}`);
			if (n.minLength !== undefined && v.length < n.minLength) return bad(`must be at least ${n.minLength} characters`);
			if (n.maxLength !== undefined && v.length > n.maxLength) return bad(`must be at most ${n.maxLength} characters`);
			if (n.pattern !== undefined && !new RegExp(n.pattern, "u").test(v)) return bad(`must match ${n.pattern}`);
			return;
		case "number":
			if (typeof v !== "number" || Number.isNaN(v) || !Number.isFinite(v)) return bad(`must be ${n.integer ? "a whole number" : "a number"}, got ${kind(v)}`);
			if (n.integer && !Number.isInteger(v)) return bad("must be a whole number");
			if (n.min !== undefined && v < n.min) return bad(`must be at least ${n.min}`);
			if (n.max !== undefined && v > n.max) return bad(`must be at most ${n.max}`);
			return;
		case "boolean":
			if (typeof v !== "boolean") bad(`must be true or false, got ${kind(v)}`);
			return;
		case "null":
			if (v !== null) bad(`must be null, got ${kind(v)}`);
			return;
		case "const":
			if (v !== n.value) bad(`must be ${JSON.stringify(n.value)}`);
			return;
		case "unknown":
			return;
		case "optional":
			if (v !== undefined) walk(n.of, v, path, out);
			return;
		case "array":
			if (!Array.isArray(v)) return bad(`must be an array, got ${kind(v)}`);
			if (n.minItems !== undefined && v.length < n.minItems) return bad(`must have at least ${n.minItems} item(s)`);
			if (n.maxItems !== undefined && v.length > n.maxItems) return bad(`must have at most ${n.maxItems} item(s)`);
			v.forEach((item, i) => walk(n.items, item, [...path, i], out));
			return;
		case "union": {
			const fit = n.of.find((b) => typeFits(b, v));
			if (!fit) return bad(`must be one of: ${n.of.map(describe).join(" | ")}`);
			const before = out.length;
			walk(fit, v, path, out);
			// A value of the right JSON type that fails one branch may still pass another (e.g. two string patterns).
			if (out.length > before && n.of.some((b) => b !== fit && typeFits(b, v) && passes(b, v))) out.length = before;
			return;
		}
		case "object": {
			if (!isObject(v)) return bad(`must be an object, got ${kind(v)}`);
			for (const [key, child] of Object.entries(n.props)) {
				if (!(key in v) || v[key] === undefined) {
					if (child.k !== "optional") out.push({ message: "is required", path: [...path, key] });
				} else walk(child, v[key], [...path, key], out);
			}
			for (const key of Object.keys(v)) {
				if (key in n.props) continue;
				if (n.additional === false) out.push({ message: "is not a known field", path: [...path, key] });
				else if (n.additional !== true) walk(n.additional, v[key], [...path, key], out);
			}
		}
	}
}

const passes = (n: Node, v: unknown) => { const o: Issue[] = []; walk(n, v, [], o); return o.length === 0; };
const describe = (n: Node): string =>
	n.k === "const" ? JSON.stringify(n.value) : n.k === "optional" ? describe(n.of) : n.k === "union" ? n.of.map(describe).join(" | ") : n.k;

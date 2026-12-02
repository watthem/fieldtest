import Ajv2020 from "ajv/dist/2020";
import { describe, expect, it } from "vitest";
import { s, toJsonSchema, type Infer } from "../src/index";

// The contract we enforce and the file we hand a customer must never disagree.
const Rules = s.object({
	version: s.integer({ min: 1 }),
	firm: s.string({ pattern: /^[a-z][a-z0-9-]*$/, maxLength: 40 }),
	kind: s.string({ enum: ["evaluation", "funded"] }),
	maxDrawdown: s.number({ min: 0, max: 1 }),
	effective: s.string({ pattern: /^\d{4}-\d{2}-\d{2}$/ }),
	note: s.optional(s.string({ minLength: 1 })),
	phases: s.array(s.object({ target: s.nullable(s.number()), days: s.union(s.integer({ min: 1 }), s.literal("unlimited")) }), { minItems: 1 }),
	labels: s.record(s.string()),
});

const good = { version: 3, firm: "acme-fx", kind: "funded", maxDrawdown: 0.1, effective: "2026-12-01", phases: [{ target: null, days: "unlimited" }, { target: 0.08, days: 30 }], labels: { a: "b" } };
const cases: [string, unknown][] = [
	["valid", good],
	["valid with note", { ...good, note: "x" }],
	["not an object", [good]],
	["missing version", { ...good, version: undefined }],
	["version 0", { ...good, version: 0 }],
	["version 1.5", { ...good, version: 1.5 }],
	["bad firm", { ...good, firm: "Acme" }],
	["bad kind", { ...good, kind: "demo" }],
	["drawdown 2", { ...good, maxDrawdown: 2 }],
	["extra key", { ...good, extra: 1 }],
	["empty note", { ...good, note: "" }],
	["no phases", { ...good, phases: [] }],
	["phase days 0", { ...good, phases: [{ target: null, days: 0 }] }],
	["phase days other string", { ...good, phases: [{ target: null, days: "forever" }] }],
	["phase target string", { ...good, phases: [{ target: "x", days: 1 }] }],
	["labels non-string", { ...good, labels: { a: 1 } }],
];

describe("Standard Schema and JSON Schema agree", () => {
	const ajv = new Ajv2020({ strict: true });
	const validate = ajv.compile(toJsonSchema(Rules, { $id: "https://example.test/rules.json" }));
	for (const [name, value] of cases) {
		it(name, () => {
			const ours = Rules["~standard"].validate(value);
			// ajv sees JSON, so drop explicit undefined the way JSON.stringify would
			expect(ours.issues === undefined).toBe(validate(JSON.parse(JSON.stringify(value))));
		});
	}
	it("infers the output type", () => {
		const t: Infer<typeof Rules> = good as Infer<typeof Rules>;
		const note: string | undefined = t.note;
		expect(note).toBeUndefined();
	});
});

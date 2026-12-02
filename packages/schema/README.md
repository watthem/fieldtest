# @fieldtest/schema

Define a data shape once. Get a [Standard Schema](https://standardschema.dev) validator and a JSON Schema (2020-12) file from the same definition. No dependencies.

Use it when a contract has two audiences: your code, which has to enforce it, and the people you hand it to (a customer, a partner, a CI job), who need a file they can validate against. Two hand-written copies drift. One definition cannot.

```ts
import { s, toJsonSchema, type Infer } from "@fieldtest/schema";

const Rules = s.object({
  version: s.integer({ min: 1 }),
  effective: s.string({ pattern: /^\d{4}-\d{2}-\d{2}$/ }),
  kind: s.string({ enum: ["evaluation", "funded"] }),
  maxDrawdown: s.number({ min: 0, max: 1 }),
  note: s.optional(s.string()),
});

type Rules = Infer<typeof Rules>;

// 1. Validate (works anywhere a Standard Schema is accepted, including @fieldtest/core's check)
Rules["~standard"].validate({ version: 0 });
//   -> { issues: [{ message: "must be at least 1", path: ["version"] }, ...] }

// 2. Hand someone the same contract as a file
writeFileSync("rules.schema.json", JSON.stringify(toJsonSchema(Rules, { $id: "https://example.com/rules.json" }), null, 2));
```

## Builders

`s.string({ pattern, enum, minLength, maxLength })`, `s.number`, `s.integer({ min, max })`, `s.boolean`, `s.null`, `s.literal`, `s.unknown`, `s.array(item, { minItems, maxItems })`, `s.union(a, b, ...)`, `s.nullable`, `s.optional` (object keys only), `s.record(valueSchema)`, `s.object(shape, { additional })`, and `.describe("text")` on any schema.

Objects reject unknown keys by default (`additional: true` allows them).

## What it does not do

Shape only. Rules that span fields ("end date after start date", "total equals sum of parts") belong in your code. No transforms, defaults or coercion: a value either matches or it does not. A single test (`tests/agree.test.ts`) checks that the validator and an independent JSON Schema validator ([Ajv](https://ajv.js.org)) accept and reject the same values.

Born from matchstick-tte's `schema-kit.ts`, which had to hand-roll this twice.

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkSourceLinks } from "../src/source-links";

let dir: string;
const put = (rel: string, text: string) => {
	fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
	fs.writeFileSync(path.join(dir, rel), text);
};
const git = (...args: string[]) =>
	execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
		encoding: "utf8",
	}).trim();
const run = (extra = {}) =>
	checkSourceLinks({
		docs: ["docs/**/*.md"],
		cwd: dir,
		sourceRoot: dir,
		packages: { "demo-lib": "src/index.ts" },
		...extra,
	});

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "docref-"));
	put("src/math.ts", "// adds\nexport function add(a: number, b: number) {\n\treturn a + b;\n}\n");
	put("src/more.ts", "export const two = 2;\n");
	put("tsconfig.json", '{ "compilerOptions": { "paths": { "@src/*": ["./src/*"] } } }');
	put("src/index.ts", 'export * from "./math";\nexport * from "@src/more";\nexport { stale } from "./math";\n');
	git("init", "-q");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("docs to source links", () => {
	it("passes real references and links them to the line at a commit", async () => {
		put(
			"docs/a.md",
			'See [add](src:src/math.ts#add).\n\n```ts\nimport { add, two } from "demo-lib";\n// import { old } from "demo-lib";\nconst s = \'import { quoted } from "demo-lib"\';\n```\n\n```astro\n---\nimport { add } from "demo-lib";\n---\n<script>\nimport { two } from "demo-lib";\n</script>\n```\n',
		);
		git("add", "-A");
		git("commit", "-qm", "x");
		const ref = git("rev-parse", "HEAD");

		const report = await run({ link: { repoUrl: "https://example.com/o/r", ref } });

		expect(report.broken).toEqual([]);
		expect([report.links, report.imports]).toEqual([1, 4]);
		expect(report.linked["docs/a.md"]).toContain(
			`[add](https://example.com/o/r/blob/${ref}/src/math.ts#L2)`,
		);
	});

	it("reports the page, line and missing symbol", async () => {
		put(
			"docs/b.md",
			'[gone](src:src/math.ts#subtract)\n\n```ts\nimport {\n\tadd,\n\tmultiply,\n} from "demo-lib";\n```\n\n[nofile](src:src/nope.ts)\n[stale](src:src/index.ts#stale)\n\n```ts\nconst id = <T>(x: T) => x;\nimport { generic } from "demo-lib";\nconst html = "<script></script>";\n```\n',
		);

		const report = await run();

		expect(report.broken.map((b) => [b.page, b.line, b.symbol ?? b.target])).toEqual([
			["docs/b.md", 1, "subtract"],
			["docs/b.md", 6, "multiply"],
			["docs/b.md", 10, "src/nope.ts"],
			["docs/b.md", 11, "stale"],
			["docs/b.md", 15, "generic"],
		]);
	});
});

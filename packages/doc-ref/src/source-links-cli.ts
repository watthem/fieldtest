import * as fs from "node:fs";
import * as path from "node:path";
import { checkSourceLinks } from "./source-links";

export const SOURCE_LINKS_HELP = `Source links:
  doc-ref links <page-glob>... --source <dir> [options]

  --source <dir>          Root for src: paths and package entry files
  --package <name=entry>  Check imports of <name> in code blocks (repeatable)
  --repo-url <url>        With --ref and --out, write pages with line links
  --ref <commit|tag>      Commit or tag the line links point at
  --out <dir>             Where to write the linked pages (sources are not changed)
  --json                  Output as JSON`;

export async function runSourceLinks(args: string[]): Promise<number> {
	const docs: string[] = [];
	const packages: Record<string, string> = {};
	const values: Record<string, string> = {};
	let json = false;

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--json") json = true;
		else if (["--source", "--package", "--repo-url", "--ref", "--out"].includes(arg)) {
			const value = args[++i];
			if (!value || value.startsWith("--")) throw new Error(`${arg} needs a value`);
			if (arg !== "--package") values[arg] = value;
			else {
				const [name, entry] = value.split("=");
				if (!name || !entry) throw new Error("--package needs name=entry-file");
				packages[name] = entry;
			}
		} else if (arg.startsWith("-")) throw new Error(`Unknown option: ${arg}`);
		else docs.push(arg);
	}

	const { "--source": sourceRoot, "--repo-url": repoUrl, "--ref": ref, "--out": out } = values;
	if (!sourceRoot || docs.length === 0) throw new Error(SOURCE_LINKS_HELP);
	const linking = [repoUrl, ref, out].filter(Boolean).length;
	if (linking > 0 && linking < 3) throw new Error("--repo-url, --ref and --out go together");

	const report = await checkSourceLinks({
		docs,
		sourceRoot,
		packages,
		link: linking ? { repoUrl, ref } : undefined,
	});

	if (out) {
		for (const [page, text] of Object.entries(report.linked)) {
			const destination = path.resolve(out, page);
			if (destination === path.resolve(page) || page.startsWith("..")) {
				throw new Error(`--out would write outside it or over a source page: ${page}`);
			}
			fs.mkdirSync(path.dirname(destination), { recursive: true });
			fs.writeFileSync(destination, text);
		}
	}

	if (json) {
		console.log(JSON.stringify({ ...report, linked: undefined }, null, 2));
	} else {
		for (const b of report.broken) console.log(`${b.page}:${b.line}  ${b.reason}`);
		console.log(
			`${report.pages} pages, ${report.links} source links, ${report.imports} imported names, ${report.broken.length} broken`,
		);
	}
	return report.broken.length > 0 ? 1 : 0;
}

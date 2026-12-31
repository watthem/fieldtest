/**
 * Check links from Markdown pages to source code.
 *
 * Two kinds of reference are checked:
 * - `[text](src:path/to/file.ts#exportedName)` links, relative to the source root
 * - named imports from a listed package inside fenced code blocks
 *
 * Exports are resolved with the TypeScript compiler, so re-exports are followed.
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import fg from "fast-glob";
import type * as TS from "typescript";

export interface SourceLinkOptions {
	/** Glob patterns for Markdown pages, relative to cwd */
	docs: string[];
	cwd?: string;
	/** Directory that `src:` paths and package entry files are relative to */
	sourceRoot: string;
	/** Import specifier to entry file, e.g. { "my-lib": "src/index.ts" } */
	packages?: Record<string, string>;
	/** Also return each page with `src:` links turned into line links */
	link?: { repoUrl: string; ref: string };
}

export interface BrokenSourceRef {
	page: string;
	line: number;
	target: string;
	symbol?: string;
	reason: string;
}

export interface SourceLinkReport {
	pages: number;
	links: number;
	imports: number;
	broken: BrokenSourceRef[];
	/** Page to rewritten Markdown, only when `link` is set and nothing is broken */
	linked: Record<string, string>;
}

interface Location {
	file: string;
	line: number;
}

const FENCE = /^\s*(`{3,}|~{3,})/;
const SRC_LINK = /\]\(src:([^)\s#]+)(?:#([^)\s]+))?\)/g;
async function loadTypeScript(): Promise<typeof TS> {
	try {
		const mod = (await import("typescript")) as unknown as { default?: typeof TS };
		return mod.default ?? (mod as unknown as typeof TS);
	} catch {
		throw new Error("Checking source links needs the `typescript` package installed");
	}
}

/** The compiler settings of the nearest tsconfig.json, so path aliases resolve */
function projectOptions(ts: typeof TS, file: string): TS.CompilerOptions {
	const config = ts.findConfigFile(path.dirname(file), ts.sys.fileExists);
	if (!config) return {};
	const { config: json, error } = ts.readConfigFile(config, ts.sys.readFile);
	if (error) throw new Error(`Cannot read ${config}`);
	return ts.parseJsonConfigFileContent(json, ts.sys, path.dirname(config), undefined, config)
		.options;
}

/** Names imported or re-exported by real statements in a code block, not comments or strings */
function importedNames(ts: typeof TS, code: string, language: string) {
	// In TypeScript `<T>(x) => x` is a generic; read as JSX it swallows the code after it
	const kind = /^(tsx|jsx|js|javascript)$/i.test(language) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
	// Component blocks keep imports in <script>, and Astro also between --- lines. Other blocks are
	// read whole, so a script tag inside a string cannot hide the code around it.
	const parts = /^(vue|svelte|html|astro)$/i.test(language)
		? [
				...code.matchAll(/^(---\r?\n)([\s\S]*?)^---/gm),
				...code.matchAll(/(<script\b[^>]*>)([\s\S]*?)<\/script>/g),
			]
		: [];
	const segments = parts.length
		? parts.map((m) => ({ text: m[2], start: m.index + m[1].length }))
		: [{ text: code, start: 0 }];
	const found: { symbol: string; specifier: string; offset: number }[] = [];

	for (const { text, start } of segments) {
		const source = ts.createSourceFile(
			kind === ts.ScriptKind.TSX ? "block.tsx" : "block.ts",
			text,
			ts.ScriptTarget.Latest,
			true,
			kind,
		);
		const visit = (node: TS.Node) => {
			const bindings = ts.isImportDeclaration(node)
				? node.importClause?.namedBindings
				: ts.isExportDeclaration(node)
					? node.exportClause
					: undefined;
			if (bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) {
				const specifier = (node as TS.ImportDeclaration).moduleSpecifier;
				if (specifier && ts.isStringLiteral(specifier)) {
					for (const element of bindings.elements) {
						const name = element.propertyName ?? element.name;
						found.push({
							symbol: name.text,
							specifier: specifier.text,
							offset: start + name.getStart(source),
						});
					}
				}
			}
			ts.forEachChild(node, visit);
		};
		visit(source);
	}
	return found;
}

/** Read the exports of each source file once, with the line each is declared on */
function exportReader(ts: typeof TS) {
	const cache = new Map<string, Map<string, Location>>();
	return (file: string): Map<string, Location> => {
		const cached = cache.get(file);
		if (cached) return cached;

		const program = ts.createProgram([file], {
			moduleResolution: ts.ModuleResolutionKind.Bundler,
			module: ts.ModuleKind.ESNext,
			...projectOptions(ts, file),
			allowJs: true,
			noLib: true,
			types: [],
			jsx: ts.JsxEmit.Preserve,
			target: ts.ScriptTarget.ESNext,
			allowImportingTsExtensions: true,
			noEmit: true,
		});
		const checker = program.getTypeChecker();
		const source = program.getSourceFile(file);
		const moduleSymbol = source && checker.getSymbolAtLocation(source);
		const found = new Map<string, Location>();

		for (const symbol of moduleSymbol ? checker.getExportsOfModule(moduleSymbol) : []) {
			const target =
				symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
			// A re-export of a name that does not exist resolves to a symbol with no declaration
			const declaration = target.declarations?.[0];
			if (!declaration) continue;
			const declared = declaration.getSourceFile();
			const name = ts.getNameOfDeclaration(declaration) ?? declaration;
			found.set(symbol.getName(), {
				file: declared.fileName,
				line: declared.getLineAndCharacterOfPosition(name.getStart(declared)).line + 1,
			});
		}

		cache.set(file, found);
		return found;
	};
}

/** Line links are only right if the files on disk match the ref they point at */
function lineLinker(sourceRoot: string, link: { repoUrl: string; ref: string }) {
	const git = (...args: string[]) =>
		execFileSync("git", ["-C", sourceRoot, ...args], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
		}).trim();
	const top = fs.realpathSync(git("rev-parse", "--show-toplevel"));
	git("rev-parse", "--verify", `${link.ref}^{commit}`);

	return (location: Location): string => {
		const file = path.relative(top, fs.realpathSync(location.file)).split(path.sep).join("/");
		const atRef = git("rev-parse", `${link.ref}:${file}`);
		if (git("hash-object", path.join(top, file)) !== atRef) {
			throw new Error(`${file} differs from ${link.ref}; check out that ref before linking`);
		}
		const encoded = file.split("/").map(encodeURIComponent).join("/");
		return `${link.repoUrl.replace(/\/$/, "")}/blob/${link.ref}/${encoded}#L${location.line}`;
	};
}

export async function checkSourceLinks(options: SourceLinkOptions): Promise<SourceLinkReport> {
	const cwd = path.resolve(options.cwd ?? process.cwd());
	const sourceRoot = path.resolve(cwd, options.sourceRoot);
	const packages = options.packages ?? {};
	const pages = (
		await fg(options.docs, { cwd, ignore: ["**/node_modules/**", "**/dist/**"] })
	).sort();
	if (pages.length === 0) {
		throw new Error(`No Markdown pages matched: ${options.docs.join(", ")}`);
	}

	const ts = await loadTypeScript();
	const exportsOf = exportReader(ts);
	for (const [name, entry] of Object.entries(packages)) {
		if (!fs.existsSync(path.resolve(sourceRoot, entry))) {
			throw new Error(`Entry file for ${name} not found: ${entry}`);
		}
	}
	const toUrl = options.link && lineLinker(sourceRoot, options.link);
	const report: SourceLinkReport = {
		pages: pages.length,
		links: 0,
		imports: 0,
		broken: [],
		linked: {},
	};

	for (const page of pages) {
		const lines = fs.readFileSync(path.resolve(cwd, page), "utf-8").split("\n");
		let fence: string | undefined;
		let block: string[] = [];
		let blockStart = 0;
		let language = "";

		const checkImports = () => {
			const code = block.join("\n");
			for (const { symbol, specifier, offset } of importedNames(ts, code, language)) {
				const listed = Object.keys(packages).some(
					(name) => specifier === name || specifier.startsWith(`${name}/`),
				);
				if (!listed) continue;
				const entry = packages[specifier];
				const exported = entry ? exportsOf(path.resolve(sourceRoot, entry)) : undefined;
				report.imports++;
				if (exported?.has(symbol)) continue;
				report.broken.push({
					page,
					line: blockStart + code.slice(0, offset).split("\n").length,
					target: specifier,
					symbol,
					reason: exported
						? `${specifier} has no export "${symbol}"`
						: `no entry file given for ${specifier}`,
				});
			}
		};

		const output = lines.map((text, index) => {
			const marker = text.match(FENCE)?.[1];
			if (fence) {
				if (marker?.startsWith(fence) && text.trim() === marker) {
					checkImports();
					fence = undefined;
				} else block.push(text);
				return text;
			}
			if (marker) {
				fence = marker;
				block = [];
				blockStart = index + 1;
				language = text.replace(FENCE, "").trim().split(/[\s{:]/)[0];
				return text;
			}

			// Links written inside `inline code` are examples, not references
			const prose = text.replace(/(`+)[\s\S]*?\1/g, (code) => " ".repeat(code.length));
			let rewritten = "";
			let done = 0;
			for (const match of prose.matchAll(SRC_LINK)) {
				const [whole, target, symbol] = match;
				report.links++;
				const file = path.resolve(sourceRoot, target);
				const fail = (reason: string) =>
					report.broken.push({ page, line: index + 1, target, symbol, reason });
				if (path.relative(sourceRoot, file).startsWith("..")) {
					fail(`${target} is outside the source root`);
					continue;
				}
				if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
					fail(`file not found: ${target}`);
					continue;
				}
				const location = symbol ? exportsOf(file).get(symbol) : { file, line: 1 };
				if (!location) {
					fail(`${target} has no export "${symbol}"`);
					continue;
				}
				if (toUrl) {
					rewritten += `${text.slice(done, match.index)}](${toUrl(location)})`;
					done = match.index + whole.length;
				}
			}
			return rewritten + text.slice(done);
		});
		if (fence) checkImports();
		if (toUrl) report.linked[page] = output.join("\n");
	}

	if (report.broken.length > 0) report.linked = {};
	return report;
}

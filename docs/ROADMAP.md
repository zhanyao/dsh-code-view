# Roadmap

## 2.0.0 — multi-language reading (planned)

1.x is a Java-first code viewer and agent index. The 2.0 line widens the reading
surface without weakening the Java semantics that 1.x depends on.

### Scope

- **Syntax highlighting** for the languages that show up next to Java in real
  repositories: Python, C/C++, TypeScript/JavaScript (including TSX/JSX), Vue and
  Svelte single-file components. Reuse the existing tokenizer pipeline and keep
  the bundle self-contained (no editor framework, no WASM grammar packages).
- **Outline** for these languages: classes/functions/methods/sections with line
  numbers, following the existing outline shape so the side panel and structure
  popup work unchanged.
- **Content search coverage**: the 48-line chunk index already covers Java,
  mapper XML, config and Markdown. Extend it to the new file types so
  `Ctrl+Shift+F` and `code_search { kind: "text" }` match them.
- **Reading parity**: the same tree, tabs, preview tabs, find (whole-word/regex),
  folding (language-specific fold ranges) and breadcrumbs that Java files get.
- **Tests**: golden fixtures per language (highlight tokens, outline, search) plus
  a smoke test that opens each language through the same host/client path.

### Non-goals for 2.0.0

- Language servers, compilers or full type systems for non-Java languages.
- Replacing the Java index/javac engine; Java keeps its dedicated call graph,
  impact analysis and `code_*` tools.
- Publishing an editor framework (Monaco, CodeMirror) into the bundle.

### Order of work

1. Language registry + per-language highlighters and outline extractors.
2. Content-index coverage for the new file types (no schema change expected).
3. Fold ranges and tests per language.
4. Documentation, README matrix and a release once the user confirms the version.

> This plan is intentionally not scheduled; 1.x feature work continues until the
> multi-language surface is ready for a major release.
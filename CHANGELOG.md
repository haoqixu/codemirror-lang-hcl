# Changelog

All notable changes to this project are documented in this file.

## [0.3.0] - 2026-12-09

### Fixed

- Parse and highlight function calls and indexes in object values correctly. Object members must be separated by a comma or newline; spaces alone are not a separator.
- Accept contextual keywords as identifiers (e.g. `var.in`), empty quoted block labels, and Unicode identifiers, resolving the remaining cases in [#4](https://github.com/haoqixu/codemirror-lang-hcl/issues/4). Heredoc delimiters can also use Unicode identifiers.
- Bind attribute access and indexes before arithmetic and unary operators, and distinguish full splats from attribute-only splats when grouping traversal steps.
- Allow spaces and tabs inside full splat markers (`xs[ * ].id`). Allow comments between the dot and star of attribute-only splats (`xs. /*c*/ *.id`) and preserve their comment highlighting.
- Preserve comprehension context during incremental parsing and recognize `for` across disjoint parse ranges.

### Compatibility note

The `hcl()` API is unchanged. If you inspect `hclLanguage.parser` trees, use `SplatOp` to match the marker itself. In `xs[*].id[0]`, both `.id` and `[0]` now belong to `FullSplat`; in `xs.*.id[0]`, the bracket index is outside `AttrSplat`.

### Known limitation

- The parser still accepts chained attribute-only splats such as `xs.*.id.*.b`, which HCL rejects.

## [0.2.0] - 2026-08-26

### Added

- Support namespaced HCL function calls, including multi-level namespaces and calls inside template interpolations.
- Add semantic syntax nodes for block types and labels, object keys, function names and namespaces, and operators and separators.

### Changed

- Improve highlighting for block types and labels, function namespaces and names, variables, properties, delimiters, and operators.
- Highlight bare and quoted static object keys as property definitions while preserving expression highlighting for dynamic keys.
- Expand parser and highlighting coverage for functions, objects, templates, and `for` expressions.

### Compatibility note

The semantic grammar nodes change parts of the syntax tree exposed by `hclLanguage.parser`. Consumers that match syntax node names may need to update their selectors for `BlockType`, `BlockLabel`, `ObjectKey`, `FunctionNamespace`, and `FunctionName`.

[0.3.0]: https://github.com/haoqixu/codemirror-lang-hcl/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/haoqixu/codemirror-lang-hcl/compare/v0.1.0...v0.2.0

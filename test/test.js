import {hclLanguage} from "../dist/index.js"
import {TreeFragment} from "@lezer/common"
import {fileTests} from "@lezer/generator/dist/test"
import {classHighlighter, highlightTree, tagHighlighter, tags} from "@lezer/highlight"
import assert from "node:assert/strict"

import * as fs from "fs"
import * as path from "path"
import { fileURLToPath } from 'url';
let caseDir = path.dirname(fileURLToPath(import.meta.url))

for (let file of fs.readdirSync(caseDir)) {
  if (!/\.txt$/.test(file)) continue

  let name = /^[^\.]*/.exec(file)[0]
  describe(name, () => {
    for (let {name, run} of fileTests(fs.readFileSync(path.join(caseDir, file), "utf8"), file)) {
      const xfail = / \[xfail(?: at (\d+))?\]$/.exec(name)
      it(name, () => {
        const check = () => run(hclLanguage.parser)
        if (!xfail) return check()
        const failure = xfail[1] === undefined
          ? {name: "Error", message: /^Expected .+, got /}
          : {name: "SyntaxError", message: `No parse at ${xfail[1]}`}
        assert.throws(check, failure, "Expected the known failure; remove the xfail marker when fixed")
      })
    }
  })
}

describe("incremental parsing", () => {
  it("preserves the newline context of a reused object comprehension intro", () => {
    // Make ForIntro large enough for Lezer to store it as a reusable tree.
    const items = Array.from({length: 450}, (_, index) => index).join(", ")
    const prefix = `x = {\n  for k in [${items}] :\n  k => [${items}, `
    const original = `${prefix}1]\n}`
    const edited = `${prefix}2]\n}`
    const {parser} = hclLanguage
    const initial = parser.parse(original)
    const start = prefix.length
    const fragments = TreeFragment.applyChanges(TreeFragment.addTree(initial), [
      {fromA: start, toA: start + 1, fromB: start, toB: start + 1},
    ])
    const incremental = parser.parse(edited, fragments)
    const full = parser.parse(edited)

    const forIntro = tree => {
      const expr = tree.topNode.getChild("Body")?.getChild("Attribute")?.getChild("Expression")
      return expr?.getChild("ForExpr")?.getChild("ForObjectExpr")?.getChild("ForIntro")?.tree
    }
    const originalIntro = forIntro(initial)
    assert.ok(originalIntro, "expected a reusable ForIntro tree")
    assert.equal(forIntro(incremental), originalIntro, "expected ForIntro to be reused")
    incremental.iterate({
      enter(node) {
        assert.ok(!node.type.isError, `Unexpected parse error at ${node.from}`)
      },
    })
    assert.equal(incremental.toString(), full.toString())
  })

  // The long call and intervening comment make the unchanged suffix reusable.
  const args = Array(2300).fill(0).join(", ")
  for (const [collection, open, first, tail] of [
    ["tuple", "[", "1,", "]"],
    ["object", "{", "k = 1,", " = 2}"],
  ]) {
    const prefix = `x = ${open}`
    const suffix = `\n  # before the second item\n  for(${args})${tail}`
    for (const removeFirst of [true, false]) {
      const action = removeFirst ? "deleting" : "inserting"
      it(`reclassifies for after ${action} the first ${collection} item`, () => {
        const before = removeFirst ? first : ""
        const after = removeFirst ? "" : first
        const original = prefix + before + suffix
        const edited = prefix + after + suffix
        const offset = prefix.length
        const {parser} = hclLanguage
        const fragments = TreeFragment.applyChanges(TreeFragment.addTree(parser.parse(original)), [
          {fromA: offset, toA: offset + before.length, fromB: offset, toB: offset + after.length},
        ])
        const incremental = parser.parse(edited, fragments).toString()
        const full = parser.parse(edited).toString()

        assert.equal(full.includes("⚠"), removeFirst, "unexpected validity in full parse")
        assert.equal(incremental.includes("⚠"), removeFirst, "unexpected validity in incremental parse")
        assert.ok(incremental === full, "incremental tree differs from full tree")
      })
    }
  }
})

describe("disjoint parse ranges", () => {
  for (const [code, expected] of [
    ["x = [for<gap> k in xs : k]", "ForTupleExpr"],
    ["x = [fo<gap>r k in xs : k]", "ForTupleExpr"],
    ['x = [for<gap>mat("x")]', "FunctionCall"],
  ]) {
    it(`parses ${code} as ${expected}`, () => {
      const gap = code.indexOf("<gap>")
      const tree = hclLanguage.parser.configure({strict: true}).parse(code, [], [
        {from: 0, to: gap},
        {from: gap + "<gap>".length, to: code.length},
      ])
      const nodes = []
      tree.iterate({
        enter(node) {
          if (node.name === "ForTupleExpr" || node.name === "FunctionCall") nodes.push(node.name)
        },
      })
      assert.deepEqual(nodes, [expected])
    })
  }
})

describe("object member boundaries", () => {
  it("rejects object members separated only by spaces", () => {
    const parser = hclLanguage.parser.configure({strict: true})
    assert.throws(() => parser.parse("x = { a = 1 b = 2 }"), SyntaxError)
  })

  for (const [position, code] of [
    ["before the value", "x = { key =\n  1 }"],
    ["after the key", "x = { key\n  = 1 }"],
    ["after a binary operator", "x = { key = 1 +\n  2 }"],
    ["before a value in a nested object", "x = { key = ({ nested =\n  1 }) }"],
  ]) {
    it(`rejects a newline ${position}`, () => {
      const parser = hclLanguage.parser.configure({strict: true})
      assert.throws(() => parser.parse(code), SyntaxError)
    })
  }

  const longKey = `(${Array(50).fill("x").join(" + ")})`
  for (const [name, members] of [
    ["a call followed by an indexed key", ['title = upper("foo")', '["next"][0] = 42']],
    ["a variable followed by a long parenthesized key", ["a = fallback", `${longKey} = 42`]],
    ["multiline calls and indexes", ['a = upper(\n    "foo"\n  )[\n    0\n  ]', "b = 1"]],
    ["a multiline parenthesized expression", ["key = (\n    1 +\n    2\n  )", "next = 3"]],
  ]) {
    it(`preserves the member ranges for ${name}`, () => {
      for (const newline of ["\n", "\r\n"]) {
        const expected = members.map(member => member.replaceAll("\n", newline))
        const code = ["x = {", ...expected.map(member => `  ${member}  `), "}"].join(newline)
        const ranges = []
        hclLanguage.parser.parse(code).iterate({
          enter(node) {
            assert.ok(!node.type.isError, `Unexpected parse error at ${node.from}`)
            if (node.name === "ObjectElem") ranges.push(code.slice(node.from, node.to))
          },
        })
        assert.deepEqual(ranges, expected)
      }
    })
  }
})

describe("highlight", () => {
  it("highlights a call and its argument in an object value (#4)", () => {
    let code = 'tags = { Name = format("%s-x", var.name) }'
    let highlighter = tagHighlighter([
      {tag: tags.function(tags.variableName), class: "function"},
      {tag: tags.variableName, class: "variable"},
      {tag: tags.definition(tags.propertyName), class: "property-definition"},
    ])
    let styles = new Map()
    highlightTree(hclLanguage.parser.parse(code), highlighter, (from, to, classes) => {
      styles.set(code.slice(from, to), classes)
    })

    assert.equal(styles.get("format"), "function")
    assert.equal(styles.get("var"), "variable")
  })

  it("highlights splat markers without styling the surrounding whitespace", () => {
    for (const [marker, markerSpans] of [
      ["[*]", [["[*]", "tok-operator"]]],
      [".*", [[".*", "tok-operator"]]],
      [". /* inside */ *", [
        [". ", "tok-operator"],
        ["/* inside */", "tok-comment"],
        [" *", "tok-operator"],
      ]],
    ]) {
      const code = `a = xs${marker} /* comment */ .id [0]`
      const start = code.indexOf(marker)
      const spans = []
      highlightTree(hclLanguage.parser.parse(code), classHighlighter, (from, to, classes) => {
        if (from >= start) spans.push([code.slice(from, to), classes])
      })
      assert.deepEqual(spans, [
        ...markerSpans,
        ["/* comment */", "tok-comment"],
        [".", "tok-operator"],
        ["id", "tok-propertyName"],
        ["[", "tok-punctuation"],
        ["0", "tok-number"],
        ["]", "tok-punctuation"],
      ])
    }
  })

  it("highlights static object keys as property definitions", () => {
    let code = `value = {
  name = 1
  "display-name" = 2
  (var.dynamic) = 3
  "" = 4
}`
    let spans = []
    highlightTree(hclLanguage.parser.parse(code), classHighlighter, (from, to, classes) => {
      spans.push({text: code.slice(from, to), classes})
    })
    let styleFor = text => spans.find(span => span.text === text)?.classes

    assert.equal(styleFor("name"), "tok-propertyName tok-definition")
    assert.equal(styleFor('"display-name"'), "tok-propertyName tok-definition")
    assert.equal(styleFor('""'), "tok-propertyName tok-definition")
    assert.equal(styleFor("(var.dynamic)"), undefined)
    assert.equal(styleFor("var"), "tok-variableName")
    assert.equal(styleFor("dynamic"), "tok-propertyName")
  })
})

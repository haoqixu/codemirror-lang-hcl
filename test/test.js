import {hclLanguage} from "../dist/index.js"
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
      let xfail = / \[xfail at (\d+)\]$/.exec(name)
      it(name, () => {
        let check = () => run(hclLanguage.parser)
        if (!xfail) return check()
        assert.throws(check, {
          name: "SyntaxError",
          message: `No parse at ${xfail[1]}`,
        }, "Expected the known parse error; remove the xfail marker when fixed")
      })
    }
  })
}

describe("highlight", () => {
  it("highlights a call and its argument in an object value (#4) [xfail]", () => {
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

    let check = () => assert.deepEqual(
      [styles.get("format"), styles.get("var")],
      ["function", "variable"],
    )
    assert.throws(check, {
      code: "ERR_ASSERTION",
      actual: ["variable", "property-definition"],
    }, "Expected the known highlighting bug; run check directly when fixed")
  })

  it("highlights static object keys as property definitions", () => {
    let code = `value = {
  name = 1
  "display-name" = 2
  (var.dynamic) = 3
}`
    let spans = []
    highlightTree(hclLanguage.parser.parse(code), classHighlighter, (from, to, classes) => {
      spans.push({text: code.slice(from, to), classes})
    })
    let styleFor = text => spans.find(span => span.text === text)?.classes

    assert.equal(styleFor("name"), "tok-propertyName tok-definition")
    assert.equal(styleFor('"display-name"'), "tok-propertyName tok-definition")
    assert.equal(styleFor("(var.dynamic)"), undefined)
    assert.equal(styleFor("var"), "tok-variableName")
    assert.equal(styleFor("dynamic"), "tok-propertyName")
  })
})

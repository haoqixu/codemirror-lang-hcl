import { ExternalTokenizer, ContextTracker } from "@lezer/lr";
import {
  QuotedTemplateStart,
  QuotedTemplateEnd,
  templateLiteralChunk,
  TemplateInterpolationStart,
  TemplateInterpolationEnd,
  TemplateDirectiveStart,
  TemplateDirectiveEnd,
  HeredocIdentifier,
  Identifier,
  ForKeyword,
  ForIntro,
  objectNewline,
  ignoredNewline,
  ObjectOpen,
  TupleOpen,
  space,
  Comment,
  LineComment,
  BlockComment,
  CloseBrace,
  OpenParen,
  CloseParen,
  OpenBracket,
  CloseBracket,
} from "./syntax.grammar.terms";

// Lezer exposes UTF-16 code units, but identifier classes use code points.
function identifierChar(input) {
  const first = input.next;
  if (first === -1) return "";
  if (first >= 0xd800 && first <= 0xdbff) {
    const second = input.peek(1);
    if (second >= 0xdc00 && second <= 0xdfff) {
      return String.fromCharCode(first, second);
    }
  }
  return String.fromCharCode(first);
}

function readIdentifier(input) {
  let char = identifierChar(input);
  if (!/[_\p{ID_Start}]/u.test(char)) return false;
  do {
    input.advance(char.length);
    char = identifierChar(input);
  } while (/[\p{ID_Continue}-]/u.test(char));
  return true;
}

export const scanIdentifier = new ExternalTokenizer(
  (input, stack) => {
    const start = input.pos;
    const startsWithF = input.next === 102; // f
    if (!readIdentifier(input)) return;

    // Only the entire identifier "for" is a keyword at a collection opener
    // or the start of a template directive. read() skips gaps between ranges.
    const isFor =
      startsWithF &&
      stack.canShift(ForKeyword) &&
      input.read(start, input.pos) === "for";
    input.acceptToken(isFor ? ForKeyword : Identifier);
  },
  { contextual: true }
);

// At the top level of an object constructor, a newline is a token, not
// whitespace, even where the grammar doesn't allow a member separator.
export const scanNewline = new ExternalTokenizer(
  (input, stack) => {
    const length =
      input.next === 10 ? 1 : input.next === 13 && input.peek(1) === 10 ? 2 : 0;
    if (length) {
      input.advance(length);
      input.acceptToken(
        stack.context.type === ContextType.OBJECT ? objectNewline : ignoredNewline
      );
    }
  },
  { contextual: true }
);

const ContextType = {
  QUOTED_TEMPLATE: 1,
  TEMPLATE_INTERPOLATION: 2,
  TEMPLATE_DIRECTIVE: 3,
  HEREDOC_TEMPLATE: 4,
  OBJECT: 5,
  FOR_OBJECT: 6,
  EXPRESSION_GROUP: 7,
  TUPLE: 8,
  FOR_TUPLE: 9,
};

const hashStr = function (str) {
  var hash = 0,
    i,
    chr;
  if (str.length === 0) return hash;
  for (i = 0; i < str.length; i++) {
    chr = str.charCodeAt(i);
    hash = (hash << 5) - hash + chr;
    hash |= 0; // Convert to 32bit integer
  }
  return hash;
};

class Context {
  constructor(parent, type, heredoc_identifier = "", atCollectionStart = false) {
    this.parent = parent;
    this.type = type;
    this.heredoc_identifier = heredoc_identifier;
    this.atCollectionStart = atCollectionStart;
    // Reuse must not move a node into or out of the initial `for` position.
    this.hash =
      (parent ? (parent.hash + parent.hash) << 8 : 0) +
      (type << 4) +
      (atCollectionStart ? 1 : 0) +
      (this.heredoc_identifier === "" ? 0 : hashStr(this.heredoc_identifier));
  }
}

const topCtx = new Context(null, 0, "");

// Track comprehensions separately so nodes from their bodies cannot be
// reused as ordinary collection items. For-object bodies also ignore newlines.
function enterComprehension(context) {
  const type =
    context.type === ContextType.OBJECT ? ContextType.FOR_OBJECT : ContextType.FOR_TUPLE;
  return new Context(context.parent, type);
}

function isTupleContext(context) {
  return context.type === ContextType.TUPLE || context.type === ContextType.FOR_TUPLE;
}

function isTrivia(term) {
  return (
    term === space || term === objectNewline || term === ignoredNewline ||
    term === Comment || term === LineComment || term === BlockComment
  );
}

export const trackContext = new ContextTracker({
  start: topCtx,
  shift(context, term, stack, input) {
    if (context.atCollectionStart && !isTrivia(term)) {
      if (term === ForKeyword) return enterComprehension(context);
      // The first non-trivia token has chosen the ordinary collection path.
      context = new Context(context.parent, context.type);
    }
    if (term === ObjectOpen) {
      return new Context(context, ContextType.OBJECT, "", true);
    }
    if (term === TupleOpen) {
      return new Context(context, ContextType.TUPLE, "", true);
    }
    if (term === CloseBracket && isTupleContext(context)) {
      return context.parent;
    }
    if (
      term === CloseBrace &&
      (context.type === ContextType.OBJECT || context.type === ContextType.FOR_OBJECT)
    ) {
      return context.parent;
    }

    // Track nested groups so their closing delimiters leave the enclosing
    // collection intact. These groups also suspend object newline rules.
    if (
      (term === OpenParen || term === OpenBracket) &&
      (context.type === ContextType.OBJECT ||
        context.type === ContextType.EXPRESSION_GROUP ||
        isTupleContext(context))
    ) {
      return new Context(context, ContextType.EXPRESSION_GROUP, "");
    }
    if (
      (term === CloseParen || term === CloseBracket) &&
      context.type === ContextType.EXPRESSION_GROUP
    ) {
      return context.parent;
    }

    if (term === QuotedTemplateStart) {
      return new Context(context, ContextType.QUOTED_TEMPLATE, "");
    }
    if (term === TemplateInterpolationStart) {
      return new Context(context, ContextType.TEMPLATE_INTERPOLATION, "");
    }
    if (term === TemplateDirectiveStart) {
      return new Context(context, ContextType.TEMPLATE_DIRECTIVE, "");
    }
    if (
      term === HeredocIdentifier &&
      context.type !== ContextType.HEREDOC_TEMPLATE
    ) {
      const ctx = new Context(
        context,
        ContextType.HEREDOC_TEMPLATE,
        input.read(input.pos, stack.pos)
      );
      return ctx;
    }

    if (
      term === HeredocIdentifier &&
      context.type === ContextType.HEREDOC_TEMPLATE
    ) {
      return context.parent;
    }
    switch (term) {
      case QuotedTemplateEnd:
      case TemplateInterpolationEnd:
      case TemplateDirectiveEnd:
        return context.parent;
    }

    return context;
  },
  reuse(context, node, stack) {
    if (!context.atCollectionStart) return context;
    // Reusing a node bypasses its token shifts, including ForKeyword.
    if (node.type.id === ForIntro) return enterComprehension(context);
    if (!isTrivia(node.type.id) && !stack.canShift(ForKeyword)) {
      return new Context(context.parent, context.type);
    }
    return context;
  },
  hash(context) {
    return context.hash;
  },
});

// export const insertSemicolon = new ExternalTokenizer(
//   (input, stack) => {
//     let { next } = input;
//     if (next == braceR || next == -1 || stack.context)
//       input.acceptToken(insertSemi);
//   },
//   { contextual: true, fallback: true }
// );

export const scanQuotedTemplateStart = new ExternalTokenizer(
  (input, stack) => {
    if (
      stack.canShift(QuotedTemplateStart) &&
      !(stack.context && stack.context.type === ContextType.QUOTED_TEMPLATE) &&
      String.fromCharCode(input.next) === '"'
    ) {
      input.advance();
      return input.acceptToken(QuotedTemplateStart);
    }
  },
  { contextual: true, fallback: true }
);
export const scanQuotedTemplateEnd = new ExternalTokenizer(
  (input, stack) => {
    if (
      stack.canShift(QuotedTemplateEnd) &&
      stack.context &&
      stack.context.type === ContextType.QUOTED_TEMPLATE &&
      String.fromCharCode(input.next) === '"'
    ) {
      input.advance();
      return input.acceptToken(QuotedTemplateEnd);
    }
  },
  { contextual: true, fallback: true }
);

export const scanTemplateLiteralChunk = new ExternalTokenizer(
  (input, stack) => {
    if (
      stack.canShift(templateLiteralChunk) &&
      stack.context &&
      stack.context.type === ContextType.QUOTED_TEMPLATE
    ) {
      switch (String.fromCharCode(input.next)) {
        case "\\":
          input.advance();
          switch (String.fromCharCode(input.next)) {
            case '"':
            case "n":
            case "r":
            case "t":
            case "\\":
              input.advance();
              return input.acceptToken(templateLiteralChunk);
            case "u":
              for (let i = 0; i < 4; i++) {
                input.advance();
                if (!/[0-9a-fA-F]/.test(String.fromCharCode(input.next))) {
                  return;
                }
              }
              input.advance();
              return input.acceptToken(templateLiteralChunk);
            case "U":
              for (let i = 0; i < 8; i++) {
                input.advance();
                if (!/[0-9a-fA-F]/.test(String.fromCharCode(input.next))) {
                  return;
                }
              }
              input.advance();
              return input.acceptToken(templateLiteralChunk);
            default:
              return;
          }
      }
    }

    if (
      stack.canShift(templateLiteralChunk) &&
      stack.context &&
      (stack.context.type === ContextType.QUOTED_TEMPLATE ||
        stack.context.type === ContextType.HEREDOC_TEMPLATE) &&
      input.next !== -1
    ) {
      input.advance();
      return input.acceptToken(templateLiteralChunk);
    }
  },
  { contextual: true, fallback: true }
);
export const scanTemplateInterpolationStart = new ExternalTokenizer(
  (input, stack) => {
    if (
      stack.canShift(TemplateInterpolationStart) &&
      stack.canShift(templateLiteralChunk) &&
      !(
        stack.context &&
        stack.context.type === ContextType.TEMPLATE_INTERPOLATION
      ) &&
      String.fromCharCode(input.next) === "$"
    ) {
      input.advance();
      if (String.fromCharCode(input.next) === "{") {
        input.advance();
        return input.acceptToken(TemplateInterpolationStart);
      }

      // escape sequence
      if (String.fromCharCode(input.next) === "$") {
        input.advance();
        if (String.fromCharCode(input.next) === "{") {
          // $${
          input.advance();
          return input.acceptToken(templateLiteralChunk);
        }
      }

      return input.acceptToken(templateLiteralChunk);
    }
  },
  { contextual: true, fallback: true }
);
export const scanTemplateInterpolationEnd = new ExternalTokenizer(
  (input, stack) => {
    if (
      stack.canShift(TemplateInterpolationEnd) &&
      stack.context &&
      stack.context.type === ContextType.TEMPLATE_INTERPOLATION &&
      String.fromCharCode(input.next) === "}"
    ) {
      input.advance();
      return input.acceptToken(TemplateInterpolationEnd);
    }
  },
  { contextual: true, fallback: true }
);
export const scanTemplateDirectiveStart = new ExternalTokenizer(
  (input, stack) => {
    if (
      stack.canShift(TemplateDirectiveStart) &&
      stack.canShift(templateLiteralChunk) &&
      !(
        stack.context && stack.context.type === ContextType.TEMPLATE_DIRECTIVE
      ) &&
      String.fromCharCode(input.next) === "%"
    ) {
      input.advance();
      if (String.fromCharCode(input.next) === "{") {
        input.advance();
        return input.acceptToken(TemplateDirectiveStart);
      }

      // escape sequence
      if (String.fromCharCode(input.next) === "%") {
        input.advance();
        if (String.fromCharCode(input.next) === "{") {
          // $${
          input.advance();
          return input.acceptToken(templateLiteralChunk);
        }
      }

      return input.acceptToken(templateLiteralChunk);
    }
  },
  { contextual: true, fallback: true }
);
export const scanTemplateDirectiveEnd = new ExternalTokenizer(
  (input, stack) => {
    if (
      stack.canShift(TemplateDirectiveEnd) &&
      stack.context &&
      stack.context.type === ContextType.TEMPLATE_DIRECTIVE &&
      String.fromCharCode(input.next) === "}"
    ) {
      input.advance();
      return input.acceptToken(TemplateDirectiveEnd);
    }
  },
  { contextual: true, fallback: true }
);

export const scanHeredocIdentifier = new ExternalTokenizer(
  (input, stack) => {
    if (
      stack.canShift(HeredocIdentifier) &&
      !(stack.context && stack.context.type === ContextType.HEREDOC_TEMPLATE) &&
      readIdentifier(input)
    ) {
      return input.acceptToken(HeredocIdentifier);
    }

    if (
      stack.canShift(HeredocIdentifier) &&
      stack.canShift(templateLiteralChunk) &&
      stack.context &&
      stack.context.type === ContextType.HEREDOC_TEMPLATE &&
      input.next != -1
    ) {
      const expected = stack.context.heredoc_identifier;

      let has_leading_whitespace_with_newline = false;
      let has_leading_whitespace = false;
      let next = String.fromCharCode(input.next);
      while (/\s/.test(next)) {
        has_leading_whitespace = true;
        if (next === "\n") {
          has_leading_whitespace_with_newline = true;
        }
        input.advance();
        next = String.fromCharCode(input.next);
      }
      if (has_leading_whitespace) {
        input.acceptToken(templateLiteralChunk);
      }

      if (!has_leading_whitespace_with_newline) {
        return;
      }

      let advance = 0;
      for (let i = 0; i < expected.length; i++) {
        if (String.fromCharCode(input.next) === expected[i]) {
          input.advance();
          advance++;
        } else {
          if (advance) {
            input.acceptToken(templateLiteralChunk);
          }
          return
        }
      }

      // check if the identifier is on a line of its own
      let i = 0;
      while (true) {
        const ch = input.peek(i);
        if (ch == -1 || String.fromCharCode(ch) === "\n") {
          return input.acceptToken(HeredocIdentifier);
        }

        if (!/\s/.test(String.fromCharCode(ch))) {
          return input.acceptToken(templateLiteralChunk);
        }

        i++;
      }
    }
  },
  { contextual: true, fallback: true }
);

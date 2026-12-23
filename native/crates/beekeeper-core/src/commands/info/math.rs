//! Safe arithmetic (`src/main/commands/lib/math.ts`): a tokenizer and a recursive-descent parser that builds a small
//! tree, which is worked out and written back as the app shows it. Nothing is ever run as code.

use std::borrow::Cow;
use std::f64::consts::{E, PI};

use crate::commands::words::{find_number, js_string, to_precision};
use crate::text::js_trim;

/// Longer text is not read as a calculation (UTF-16 units, as JavaScript counts).
const MAX_LENGTH: usize = 200;

/// A plain number, "50%" or "pi", or anything that computes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Literal,
    Modifier,
    Operation,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    DivisionByZero,
    Domain,
    Overflow,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Read {
    /// `unrecognized` tells words or symbols that are no maths from maths that is broken (a dangling operator).
    SyntaxError { unrecognized: bool },
    Failed {
        reason: Failure,
        expression: String,
        kind: Kind,
    },
    Value {
        value: f64,
        expression: String,
        kind: Kind,
    },
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Op {
    Add,
    Subtract,
    Multiply,
    Divide,
    Power,
    Modulo,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Postfix {
    Percent,
    Squared,
    Cubed,
    Degrees,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Function {
    Sqrt,
    Cbrt,
    Abs,
    Round,
    Floor,
    Ceil,
    Sin,
    Cos,
    Tan,
    Log,
    Ln,
}

#[derive(Debug, Clone)]
enum Token {
    Number {
        value: f64,
        text: Cow<'static, str>,
    },
    Constant {
        value: f64,
        text: &'static str,
    },
    Binary(Op, &'static str),
    Postfix(Postfix),
    Function(Function),
    Open,
    Close,
    /// "%": a remainder before an operand, a percentage anywhere else.
    PercentSign,
    /// Letters, which `resolve_words` turns into the others.
    Word(String),
}

const PLUS: Token = Token::Binary(Op::Add, "+");
const MINUS: Token = Token::Binary(Op::Subtract, "−");
const TIMES: Token = Token::Binary(Op::Multiply, "×");
const DIVIDE: Token = Token::Binary(Op::Divide, "÷");
const POWER: Token = Token::Binary(Op::Power, "^");
const MODULO: Token = Token::Binary(Op::Modulo, "mod");
const PI_TOKEN: Token = Token::Constant {
    value: PI,
    text: "π",
};

const fn number(value: f64, text: &'static str) -> Token {
    Token::Number {
        value,
        text: Cow::Borrowed(text),
    }
}

/// The words of the operators and functions; the longest that fits is taken ("to the power of" over "to").
const PHRASES: &[(&[&str], Token)] = &[
    (&["plus"], PLUS),
    (&["minus"], MINUS),
    (&["times"], TIMES),
    (&["x"], TIMES),
    (&["multiplied", "by"], TIMES),
    (&["multiply", "by"], TIMES),
    (&["divided", "by"], DIVIDE),
    (&["divide", "by"], DIVIDE),
    (&["over"], DIVIDE),
    (&["to", "the", "power", "of"], POWER),
    (&["to", "the", "power"], POWER),
    (&["raised", "to", "the", "power", "of"], POWER),
    (&["raised", "to", "the", "power"], POWER),
    (&["raised", "to"], POWER),
    (&["mod"], MODULO),
    (&["modulo"], MODULO),
    (&["squared"], Token::Postfix(Postfix::Squared)),
    (&["cubed"], Token::Postfix(Postfix::Cubed)),
    (&["percent"], Token::Postfix(Postfix::Percent)),
    (&["per", "cent"], Token::Postfix(Postfix::Percent)),
    (&["degrees"], Token::Postfix(Postfix::Degrees)),
    (&["degree"], Token::Postfix(Postfix::Degrees)),
    (&["square", "root"], Token::Function(Function::Sqrt)),
    (&["sqrt"], Token::Function(Function::Sqrt)),
    (&["cube", "root"], Token::Function(Function::Cbrt)),
    (&["cbrt"], Token::Function(Function::Cbrt)),
    (&["absolute", "value"], Token::Function(Function::Abs)),
    (&["abs"], Token::Function(Function::Abs)),
    (&["round"], Token::Function(Function::Round)),
    (&["floor"], Token::Function(Function::Floor)),
    (&["ceil"], Token::Function(Function::Ceil)),
    (&["ceiling"], Token::Function(Function::Ceil)),
    (&["sin"], Token::Function(Function::Sin)),
    (&["sine"], Token::Function(Function::Sin)),
    (&["cos"], Token::Function(Function::Cos)),
    (&["cosine"], Token::Function(Function::Cos)),
    (&["tan"], Token::Function(Function::Tan)),
    (&["tangent"], Token::Function(Function::Tan)),
    (&["log"], Token::Function(Function::Log)),
    (&["logarithm"], Token::Function(Function::Log)),
    (&["ln"], Token::Function(Function::Ln)),
    (&["natural", "log"], Token::Function(Function::Ln)),
    (&["natural", "logarithm"], Token::Function(Function::Ln)),
    (&["pi"], PI_TOKEN),
    (&["half"], number(0.5, "half")),
    (&["quarter"], number(0.25, "quarter")),
    (
        &["e"],
        Token::Constant {
            value: E,
            text: "e",
        },
    ),
];

/// `(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+` at `at`: where the number there ends.
fn number_end(chars: &[char], at: usize) -> Option<usize> {
    let digits = |from: usize| {
        chars.get(from..).map_or(0, |rest| {
            rest.iter().take_while(|c| c.is_ascii_digit()).count()
        })
    };
    let fraction = |from: usize| match chars.get(from) {
        Some('.') if digits(from + 1) > 0 => from + 1 + digits(from + 1),
        _ => from,
    };
    let whole = digits(at);
    let mut end = at + whole;
    if whole == 0 {
        return Some(fraction(at)).filter(|&end| end > at);
    }
    if whole <= 3 {
        while chars.get(end) == Some(&',') && digits(end + 1) >= 3 {
            end += 4;
        }
    }
    Some(fraction(end))
}

fn lex(source: &str) -> Option<Vec<Token>> {
    let chars: Vec<char> = source.chars().collect();
    let mut tokens = Vec::new();
    let mut at = 0;
    while let Some(&c) = chars.get(at) {
        if c == ' ' {
            at += 1;
        } else if c.is_ascii_digit() || c == '.' {
            let end = number_end(&chars, at)?;
            let text: String = chars[at..end].iter().collect();
            let value = text.replace(',', "").parse().ok()?;
            tokens.push(Token::Number {
                value,
                text: text.into(),
            });
            at = end;
        } else if c.is_ascii_lowercase() {
            let word: String = chars[at..]
                .iter()
                .take_while(|c| c.is_ascii_lowercase())
                .collect();
            at += word.len();
            tokens.push(Token::Word(word));
        } else {
            at += 1;
            tokens.push(match c {
                '+' => PLUS,
                '-' | '−' => MINUS,
                '*' if chars.get(at) == Some(&'*') => {
                    at += 1;
                    POWER
                }
                '*' | '×' | '·' => TIMES,
                '/' | '÷' => DIVIDE,
                '^' => POWER,
                '%' => Token::PercentSign,
                '(' | '[' => Token::Open,
                ')' | ']' => Token::Close,
                '°' => Token::Postfix(Postfix::Degrees),
                '√' => Token::Function(Function::Sqrt),
                'π' => PI_TOKEN,
                _ => return None,
            });
        }
    }
    Some(tokens)
}

/// Turns words ("divided by", "five", "square root") into tokens; None on unknown words.
fn resolve_words(raw: Vec<Token>) -> Option<Vec<Token>> {
    let mut resolved: Vec<Token> = Vec::new();
    let mut at = 0;
    while let Some(token) = raw.get(at) {
        if !matches!(token, Token::Word(_)) {
            resolved.push(token.clone());
            at += 1;
            continue;
        }
        let run: Vec<String> = raw[at..]
            .iter()
            .map_while(|token| match token {
                Token::Word(word) => Some(word.clone()),
                _ => None,
            })
            .collect();
        if run[0] == "of" {
            // "15% of 2400" multiplies; "square root of 144" just reads naturally.
            if !matches!(resolved.last(), Some(Token::Function(_))) {
                resolved.push(Token::Binary(Op::Multiply, "of"));
            }
            at += 1;
            continue;
        }
        if let Some(found) = find_number(&run, 0).filter(|found| found.start == 0) {
            resolved.push(Token::Number {
                value: found.value,
                text: js_string(found.value).into(),
            });
            at += found.end;
            continue;
        }
        let (words, phrase) = PHRASES
            .iter()
            .filter(|(words, _)| {
                words.len() <= run.len() && words.iter().zip(&run).all(|(a, b)| a == b)
            })
            .max_by_key(|(words, _)| words.len())?;
        resolved.push(phrase.clone());
        at += words.len();
    }
    Some(resolved)
}

fn resolve_percent_signs(tokens: &[Token]) -> Vec<Token> {
    tokens
        .iter()
        .enumerate()
        .map(|(at, token)| match token {
            Token::PercentSign => match tokens.get(at + 1) {
                Some(
                    Token::Number { .. }
                    | Token::Open
                    | Token::Constant { .. }
                    | Token::Function(_),
                ) => MODULO,
                _ => Token::Postfix(Postfix::Percent),
            },
            other => other.clone(),
        })
        .collect()
}

#[derive(Debug)]
enum Node {
    Number(f64, Cow<'static, str>),
    Constant(f64, &'static str),
    Negate(Box<Node>),
    Binary(Op, &'static str, Box<Node>, Box<Node>),
    Postfix(Postfix, Box<Node>),
    Call(Function, Box<Node>),
    Group(Box<Node>),
}

/// Maths that is broken.
struct Broken;

type Parsed = Result<Node, Broken>;

struct Parser<'a> {
    tokens: &'a [Token],
    at: usize,
}

impl Parser<'_> {
    fn parse(mut self) -> Parsed {
        let tree = self.expression()?;
        if self.at < self.tokens.len() {
            return Err(Broken);
        }
        Ok(tree)
    }

    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.at)
    }

    fn expression(&mut self) -> Parsed {
        let mut left = self.term()?;
        while let Some(&Token::Binary(op @ (Op::Add | Op::Subtract), symbol)) = self.peek() {
            self.at += 1;
            left = Node::Binary(op, symbol, Box::new(left), Box::new(self.term()?));
        }
        Ok(left)
    }

    fn term(&mut self) -> Parsed {
        let mut left = self.unary()?;
        loop {
            let (op, symbol) = match self.peek() {
                Some(&Token::Binary(op @ (Op::Multiply | Op::Divide | Op::Modulo), symbol)) => {
                    self.at += 1;
                    (op, symbol)
                }
                // Implicit multiplication: "2(3+4)", "2pi".
                Some(Token::Open | Token::Constant { .. } | Token::Function(_)) => {
                    (Op::Multiply, "×")
                }
                _ => return Ok(left),
            };
            left = Node::Binary(op, symbol, Box::new(left), Box::new(self.unary()?));
        }
    }

    fn unary(&mut self) -> Parsed {
        if let Some(&Token::Binary(op @ (Op::Add | Op::Subtract), _)) = self.peek() {
            self.at += 1;
            let operand = self.unary()?;
            return Ok(if op == Op::Subtract {
                Node::Negate(Box::new(operand))
            } else {
                operand
            });
        }
        self.power()
    }

    fn power(&mut self) -> Parsed {
        let base = self.postfix()?;
        if let Some(Token::Binary(Op::Power, _)) = self.peek() {
            self.at += 1;
            let exponent = self.unary()?;
            return Ok(Node::Binary(
                Op::Power,
                "^",
                Box::new(base),
                Box::new(exponent),
            ));
        }
        Ok(base)
    }

    fn postfix(&mut self) -> Parsed {
        let mut node = self.primary()?;
        while let Some(&Token::Postfix(op)) = self.peek() {
            self.at += 1;
            node = Node::Postfix(op, Box::new(node));
        }
        Ok(node)
    }

    fn primary(&mut self) -> Parsed {
        let token = self.tokens.get(self.at);
        self.at += 1;
        match token {
            Some(Token::Number { value, text }) => Ok(Node::Number(*value, text.clone())),
            Some(&Token::Constant { value, text }) => Ok(Node::Constant(value, text)),
            Some(Token::Open) => {
                let inner = self.expression()?;
                if !matches!(self.peek(), Some(Token::Close)) {
                    return Err(Broken);
                }
                self.at += 1;
                Ok(Node::Group(Box::new(inner)))
            }
            Some(&Token::Function(function)) => {
                let argument = if matches!(self.peek(), Some(Token::Open)) {
                    self.primary()?
                } else {
                    self.unary()?
                };
                Ok(Node::Call(function, Box::new(argument)))
            }
            _ => Err(Broken),
        }
    }
}

/// JavaScript's `Math.round`: halves go up.
fn js_round(value: f64) -> f64 {
    let floor = value.floor();
    if value - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

fn apply_function(function: Function, value: f64) -> Result<f64, Failure> {
    Ok(match function {
        Function::Sqrt if value < 0.0 => return Err(Failure::Domain),
        Function::Log | Function::Ln if value <= 0.0 => return Err(Failure::Domain),
        Function::Sqrt => value.sqrt(),
        Function::Cbrt => value.cbrt(),
        Function::Abs => value.abs(),
        Function::Round => js_round(value),
        Function::Floor => value.floor(),
        Function::Ceil => value.ceil(),
        Function::Sin => value.sin(),
        Function::Cos => value.cos(),
        Function::Tan => value.tan(),
        Function::Log => value.log10(),
        Function::Ln => value.ln(),
    })
}

fn apply_binary(op: Op, left: f64, right: f64) -> Result<f64, Failure> {
    Ok(match op {
        Op::Add => left + right,
        Op::Subtract => left - right,
        Op::Multiply => left * right,
        Op::Divide | Op::Modulo if right == 0.0 => return Err(Failure::DivisionByZero),
        Op::Divide => left / right,
        Op::Modulo => left % right,
        Op::Power if left == 0.0 && right < 0.0 => return Err(Failure::DivisionByZero),
        Op::Power => {
            let result = left.powf(right);
            if result.is_nan() {
                return Err(Failure::Domain);
            }
            result
        }
    })
}

fn value_of(node: &Node) -> Result<f64, Failure> {
    let value = match node {
        Node::Number(value, _) | Node::Constant(value, _) => return Ok(*value),
        Node::Group(inner) => return value_of(inner),
        Node::Negate(operand) => return Ok(-value_of(operand)?),
        Node::Postfix(op, operand) => {
            let operand = value_of(operand)?;
            match op {
                Postfix::Percent => operand / 100.0,
                Postfix::Squared => operand * operand,
                Postfix::Cubed => operand * operand * operand,
                Postfix::Degrees => (operand * PI) / 180.0,
            }
        }
        Node::Call(function, argument) => apply_function(*function, value_of(argument)?)?,
        Node::Binary(op, _, left, right) => {
            let left = value_of(left)?;
            // "100 + 10%" and "100 - 25%" mean a percentage of the left operand.
            let right = if matches!(op, Op::Add | Op::Subtract)
                && matches!(**right, Node::Postfix(Postfix::Percent, _))
            {
                left * value_of(right)?
            } else {
                value_of(right)?
            };
            apply_binary(*op, left, right)?
        }
    };
    if value.is_finite() {
        Ok(value)
    } else {
        Err(Failure::Overflow)
    }
}

fn render(node: &Node) -> String {
    match node {
        Node::Number(_, text) => text.to_string(),
        Node::Constant(_, text) => (*text).to_string(),
        Node::Group(inner) => format!("({})", render(inner)),
        Node::Negate(operand) => format!("−{}", render(operand)),
        Node::Postfix(op, operand) => {
            let suffix = match op {
                Postfix::Percent => "%",
                Postfix::Squared => "²",
                Postfix::Cubed => "³",
                Postfix::Degrees => "°",
            };
            format!("{}{suffix}", render(operand))
        }
        Node::Call(function, argument) => {
            let name = match function {
                Function::Sqrt => "sqrt",
                Function::Cbrt => "cbrt",
                Function::Abs => "abs",
                Function::Round => "round",
                Function::Floor => "floor",
                Function::Ceil => "ceil",
                Function::Sin => "sin",
                Function::Cos => "cos",
                Function::Tan => "tan",
                Function::Log => "log",
                Function::Ln => "ln",
            };
            if matches!(**argument, Node::Group(_)) {
                format!("{name}{}", render(argument))
            } else {
                format!("{name}({})", render(argument))
            }
        }
        Node::Binary(Op::Power, _, left, right) => format!("{}^{}", render(left), render(right)),
        Node::Binary(_, symbol, left, right) => {
            format!("{} {symbol} {}", render(left), render(right))
        }
    }
}

fn kind_of(node: &Node) -> Kind {
    match node {
        Node::Number(..) => Kind::Literal,
        Node::Group(inner) | Node::Negate(inner) => kind_of(inner),
        Node::Constant(..) => Kind::Modifier,
        Node::Postfix(Postfix::Squared | Postfix::Cubed, _) => Kind::Operation,
        Node::Postfix(..) => Kind::Modifier,
        Node::Call(..) | Node::Binary(..) => Kind::Operation,
    }
}

/// Reads and works out `source` (already lower case).
pub fn evaluate(source: &str) -> Read {
    let text = js_trim(source);
    if text.is_empty() {
        return Read::SyntaxError {
            unrecognized: false,
        };
    }
    let tokens = (text.encode_utf16().count() <= MAX_LENGTH)
        .then(|| lex(text).and_then(resolve_words))
        .flatten();
    let Some(tokens) = tokens else {
        return Read::SyntaxError { unrecognized: true };
    };
    let tokens = resolve_percent_signs(&tokens);
    let Ok(tree) = (Parser {
        tokens: &tokens,
        at: 0,
    })
    .parse() else {
        return Read::SyntaxError {
            unrecognized: false,
        };
    };
    let expression = render(&tree);
    let kind = kind_of(&tree);
    match value_of(&tree) {
        Ok(value) => Read::Value {
            value: to_precision(value, 12),
            expression,
            kind,
        },
        Err(reason) => Read::Failed {
            reason,
            expression,
            kind,
        },
    }
}

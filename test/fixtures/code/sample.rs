//! A receipt.
/* outer /* inner */ still
   a comment */
use std::fmt;

pub struct Receipt<'a> { name: &'a str, cents: u32 }

impl<'a> fmt::Display for Receipt<'a> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let quote = '"';
        let raw = r#"a "raw"
string"#;
        for i in 0..10u32 { write!(f, "{}{}", i, '\n')?; }
        write!(f, "{}{}{}{}", self.name, self.cents, quote, raw)
    }
}

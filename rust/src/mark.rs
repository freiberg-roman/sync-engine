// "Everything up to here": the table, the start of the server and a running number, `k3fa-9x2m-4812`. All three are
// needed. A number alone is given twice by a server that was set back to a backup, and a caller that is ahead of it
// would never hear of anything again.

use std::fmt;

/// What the engine numbers by. An app that keeps it goes on counting after a start; one that keeps nothing begins a new
/// table each time, and whoever follows it fetches everything once.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Table {
    pub name: String,
    /// Every start of the server on this table, the present one last.
    pub starts: Vec<String>,
    /// The last number given.
    pub number: u64,
}

impl Table {
    pub fn new() -> Table {
        Table { name: name(), starts: vec![name()], number: 0 }
    }

    pub fn start(&self) -> &str {
        self.starts.last().map_or("", String::as_str)
    }
}

impl Default for Table {
    fn default() -> Table {
        Table::new()
    }
}

/// Four letters or digits that nobody else has: 20 random bits, which a table and a start have twice.
fn name() -> String {
    // Without those that are taken for another.
    const LETTERS: &[u8; 32] = b"abcdefghjkmnpqrstuvwxyz023456789";
    let mut bytes = [0u8; 4];
    getrandom::fill(&mut bytes).expect("the system has randomness");
    bytes.iter().map(|byte| LETTERS[usize::from(byte % 32)] as char).collect()
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Mark {
    pub table: String,
    pub start: String,
    pub number: u64,
}

impl Mark {
    /// None if it is not one.
    pub fn read(text: &str) -> Option<Mark> {
        let mut parts = text.split('-');
        let mut word = || {
            let part = parts.next()?;
            let is_plain = !part.is_empty() && part.chars().all(|c| c.is_ascii_alphanumeric());
            is_plain.then(|| part.to_string())
        };
        let (table, start, number) = (word()?, word()?, word()?);
        let number = number.parse().ok()?;
        parts.next().is_none().then_some(Mark { table, start, number })
    }
}

impl fmt::Display for Mark {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}-{}-{}", self.table, self.start, self.number)
    }
}

/// Why a feed is told whole.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Whole {
    /// The caller has nothing of it yet.
    First,
    /// The mark is of another table: what came after it is not known here.
    Expired,
    /// The mark is of this table and later than anything it knows: the server was set back.
    Restored,
}

impl Table {
    /// From which number on a caller has to hear what is new, or why it has to hear everything.
    pub(crate) fn since(&self, mark: Option<&Mark>) -> Result<u64, Whole> {
        let mark = mark.ok_or(Whole::First)?;
        if mark.table != self.name {
            return Err(Whole::Expired);
        }
        let is_known = self.starts.contains(&mark.start) && mark.number <= self.number;
        if is_known { Ok(mark.number) } else { Err(Whole::Restored) }
    }

    pub(crate) fn mark(&self) -> Mark {
        Mark { table: self.name.clone(), start: self.start().to_string(), number: self.number }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mark_is_read_as_it_was_written() {
        let mark = Mark { table: "k3fa".into(), start: "9x2m".into(), number: 4812 };
        assert_eq!(mark.to_string(), "k3fa-9x2m-4812");
        assert_eq!(Mark::read("k3fa-9x2m-4812"), Some(mark));
        for text in
            ["", "4812", "k3fa-4812", "k3fa-9x2m-", "k3fa-9x2m-x", "k3fa--4812", "k3fa-9x2m-1-2", "k 3-9-1", "a-b--1"]
        {
            assert_eq!(Mark::read(text), None, "{text:?}");
        }
    }

    #[test]
    fn a_new_table_is_like_no_other() {
        let (one, other) = (Table::new(), Table::new());
        assert_ne!((&one.name, one.start()), (&other.name, other.start()));
        assert_eq!(Mark::read(&one.mark().to_string()), Some(one.mark()));
        assert_eq!(one.since(Some(&one.mark())), Ok(0));
    }

    #[test]
    fn a_mark_is_known_or_it_is_said_why_not() {
        let table = Table { name: "k3fa".into(), starts: vec!["7c1p".into(), "9x2m".into()], number: 12 };
        let since = |text: &str| table.since(Mark::read(text).as_ref());
        assert_eq!(table.since(None), Err(Whole::First));
        assert_eq!(since("k3fa-9x2m-12"), Ok(12));
        assert_eq!(since("k3fa-7c1p-3"), Ok(3), "from before the last start");
        assert_eq!(since("k3fa-9x2m-13"), Err(Whole::Restored), "a number that was never given");
        assert_eq!(since("k3fa-zzzz-3"), Err(Whole::Restored), "a start that is forgotten");
        assert_eq!(since("q8we-9x2m-12"), Err(Whole::Expired));
    }
}

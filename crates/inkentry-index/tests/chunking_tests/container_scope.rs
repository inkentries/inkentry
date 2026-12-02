// A chunk's parent scope names the container it belongs to in the language's
// own words. It reaches the embedded text, so `impl_item` or
// `class_declaration` would put grammar vocabulary into every vector.

use inkentry_index::{Chunk, SourceParser};

fn chunk<'a>(chunks: &'a [Chunk], name: &str) -> &'a Chunk {
    chunks
        .iter()
        .find(|c| c.name.as_deref() == Some(name))
        .unwrap_or_else(|| panic!("no chunk named {name:?}: {chunks:#?}"))
}

#[test]
fn a_rust_impl_is_named_after_its_type_and_scopes_its_methods() {
    let src = "struct Invoice;\n\
               impl Invoice {\n    pub fn total(&self) -> u32 { 1 }\n}\n";
    let chunks = SourceParser::parse(src, "invoice.rs", "rust").unwrap();

    let imp = chunks
        .iter()
        .find(|c| c.kind.to_string() == "impl")
        .expect("impl chunk");
    assert_eq!(imp.name.as_deref(), Some("Invoice"));
    assert_eq!(
        chunk(&chunks, "total").parent_scope.as_deref(),
        Some("impl Invoice")
    );
}

#[test]
fn a_rust_trait_impl_scope_names_the_trait_and_the_type() {
    let src = "struct Invoice;\n\
               impl std::fmt::Display for Invoice {\n    \
               fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { Ok(()) }\n}\n";
    let chunks = SourceParser::parse(src, "invoice.rs", "rust").unwrap();

    assert_eq!(
        chunk(&chunks, "fmt").parent_scope.as_deref(),
        Some("impl std::fmt::Display for Invoice")
    );
}

#[test]
fn a_rust_trait_s_default_method_is_scoped_to_the_trait() {
    let src = "trait Billable {\n    fn charge(&self) {}\n}\n";
    let chunks = SourceParser::parse(src, "billable.rs", "rust").unwrap();

    assert_eq!(
        chunk(&chunks, "charge").parent_scope.as_deref(),
        Some("trait Billable")
    );
}

#[test]
fn a_go_method_is_scoped_to_its_receiver_type() {
    let src = "package main\n\ntype Server struct{}\n\n\
               func (s *Server) Start() error { return nil }\n\n\
               func (c Cache[K]) Get(k K) {}\n\n\
               func Run() {}\n";
    let chunks = SourceParser::parse(src, "server.go", "go").unwrap();

    assert_eq!(
        chunk(&chunks, "Start").parent_scope.as_deref(),
        Some("type Server")
    );
    assert_eq!(
        chunk(&chunks, "Get").parent_scope.as_deref(),
        Some("type Cache")
    );
    assert_eq!(chunk(&chunks, "Run").parent_scope, None);
}

#[test]
fn class_scopes_use_the_keyword_not_the_grammar_node_kind() {
    let ts = "export class Invoice {\n  total(): number { return 1; }\n}\n";
    let chunks = SourceParser::parse(ts, "invoice.ts", "typescript").unwrap();
    assert_eq!(
        chunk(&chunks, "total").parent_scope.as_deref(),
        Some("class Invoice")
    );

    let py = "class Billing:\n    def charge(self):\n        return 1\n";
    let chunks = SourceParser::parse(py, "billing.py", "python").unwrap();
    assert_eq!(
        chunk(&chunks, "charge").parent_scope.as_deref(),
        Some("class Billing")
    );
}

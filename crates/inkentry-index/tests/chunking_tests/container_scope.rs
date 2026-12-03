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

fn scope<'a>(chunks: &'a [Chunk], name: &str) -> Option<&'a str> {
    chunk(chunks, name).parent_scope.as_deref()
}

#[test]
fn a_ruby_module_scopes_its_methods_and_classes() {
    let src = "module Billing\n  def charge\n    1\n  end\n\n  \
               class Invoice\n    def total; end\n  end\nend\n";
    let chunks = SourceParser::parse(src, "billing.rb", "ruby").unwrap();

    assert_eq!(scope(&chunks, "charge"), Some("module Billing"));
    assert_eq!(scope(&chunks, "Invoice"), Some("module Billing"));
    assert_eq!(scope(&chunks, "total"), Some("class Invoice"));
}

#[test]
fn csharp_struct_and_record_members_are_scoped_by_their_keyword() {
    let src = "struct Point { int X() { return 1; } }\n\
               record Money(int A) { int Cents() { return 1; } }\n";
    let chunks = SourceParser::parse(src, "types.cs", "csharp").unwrap();

    assert_eq!(scope(&chunks, "X"), Some("struct Point"));
    assert_eq!(scope(&chunks, "Cents"), Some("record Money"));
}

#[test]
fn enum_methods_are_scoped_to_the_enum() {
    let java = "enum Color { RED; int code() { return 1; } }\n";
    let chunks = SourceParser::parse(java, "Color.java", "java").unwrap();
    assert_eq!(scope(&chunks, "code"), Some("enum Color"));

    let php = "<?php\nenum Status { case A; public function label() { return 1; } }\n";
    let chunks = SourceParser::parse(php, "Status.php", "php").unwrap();
    assert_eq!(scope(&chunks, "label"), Some("enum Status"));
}

#[test]
fn cpp_struct_members_and_out_of_line_definitions_are_scoped() {
    let src = "struct S {\n  void m() {}\n  void p();\n};\n\
               void Foo::bar() {}\n\
               template<typename T> void Box<T>::put(T v) {}\n\
               void ns::A::b() {}\n\
               void free_fn() {}\n";
    let chunks = SourceParser::parse(src, "s.cpp", "cpp").unwrap();

    assert_eq!(scope(&chunks, "m"), Some("struct S"));
    assert_eq!(scope(&chunks, "p"), Some("struct S"));
    assert_eq!(scope(&chunks, "bar"), Some("Foo"));
    assert_eq!(scope(&chunks, "put"), Some("Box<T>"));
    assert_eq!(scope(&chunks, "b"), Some("ns::A"));
    assert_eq!(scope(&chunks, "free_fn"), None);
}

#[test]
fn a_cpp_definition_is_one_chunk_and_a_prototype_still_is_one() {
    let src = "int send(int x);\n\
               struct S { void m() {} void p(); };\n\
               int send(int x) { return x; }\n\
               void Foo::bar(void (*cb)(int)) { Widget w(cb); }\n";
    let chunks = SourceParser::parse(src, "net.cpp", "cpp").unwrap();
    let names: Vec<_> = chunks.iter().filter_map(|c| c.name.as_deref()).collect();

    assert_eq!(names, ["send", "S", "m", "p", "send", "bar"], "{chunks:#?}");
    assert_eq!(chunks[0].content, "send(int x)");
    assert!(chunks[4].content.starts_with("int send(int x) {"));
}

#[test]
fn ts_object_literal_methods_are_scoped_to_their_binding() {
    let src = "export const api = {\n  load() { return 1; },\n  nested: { save() {} },\n};\n\
               export default { run() {} };\n";
    let chunks = SourceParser::parse(src, "api.ts", "typescript").unwrap();

    assert_eq!(scope(&chunks, "load"), Some("const api"));
    assert_eq!(scope(&chunks, "save"), Some("const api"));
    assert_eq!(scope(&chunks, "run"), None);

    let js = "let client = { fetch() {} };\n";
    let chunks = SourceParser::parse(js, "client.js", "javascript").unwrap();
    assert_eq!(scope(&chunks, "fetch"), Some("let client"));
}

#[test]
fn ts_namespace_members_are_scoped_to_the_namespace() {
    let src = "namespace Billing {\n  export function charge() {}\n  \
               export class Invoice { total() { return 1; } }\n}\n\
               module Legacy { function g() {} }\n";
    let chunks = SourceParser::parse(src, "billing.ts", "typescript").unwrap();

    assert_eq!(scope(&chunks, "charge"), Some("namespace Billing"));
    assert_eq!(scope(&chunks, "Invoice"), Some("namespace Billing"));
    assert_eq!(scope(&chunks, "total"), Some("class Invoice"));
    assert_eq!(scope(&chunks, "g"), Some("module Legacy"));
}

#[test]
fn a_rust_inline_module_scopes_its_items() {
    let src = "mod imp {\n    pub fn open() {}\n}\n";
    let chunks = SourceParser::parse(src, "sys.rs", "rust").unwrap();

    assert_eq!(scope(&chunks, "open"), Some("mod imp"));
}

#[test]
fn swift_scopes_use_the_declaration_s_own_keyword() {
    let src = "extension Foo { func a() {} }\n\
               struct Point { func b() {} }\n\
               enum Shape { func c() {} }\n\
               actor Store { func e() {} }\n\
               class View { func f() {} }\n";
    let chunks = SourceParser::parse(src, "types.swift", "swift").unwrap();

    assert_eq!(scope(&chunks, "a"), Some("extension Foo"));
    assert_eq!(scope(&chunks, "b"), Some("struct Point"));
    assert_eq!(scope(&chunks, "c"), Some("enum Shape"));
    assert_eq!(scope(&chunks, "e"), Some("actor Store"));
    assert_eq!(scope(&chunks, "f"), Some("class View"));
}

#[test]
fn kotlin_scopes_use_the_declaration_s_own_keyword() {
    let src = "package a\n\n\
               object Repo {\n    fun find(id: Int): String {\n        return \"\"\n    }\n}\n\n\
               interface Store {\n    fun load(): String\n}\n\n\
               enum class Color {\n    RED;\n    fun code(): Int = 1\n}\n\n\
               data class User(val id: Int) {\n    fun label(): String = \"\"\n}\n";
    let chunks = SourceParser::parse(src, "repo.kt", "kotlin").unwrap();

    assert_eq!(scope(&chunks, "find"), Some("object Repo"));
    assert_eq!(scope(&chunks, "load"), Some("interface Store"));
    assert_eq!(scope(&chunks, "code"), Some("enum class Color"));
    assert_eq!(scope(&chunks, "label"), Some("class User"));
}

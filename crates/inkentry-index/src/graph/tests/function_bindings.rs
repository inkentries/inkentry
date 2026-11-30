use super::{call, calls};
use crate::parser::SourceParser;

const COMPONENTS_TSX: &str = r#"import { memo, forwardRef } from 'react'
import { formatAmount, track } from './util'

const MAX_SIZE = computeMax()

export const Picker = ({ value }: { value: number }) => {
  const onClick = () => track(value)
  return <button onClick={onClick}>{formatAmount(value)}</button>
}

export const Badge = memo(({ label }: { label: string }) => <span>{formatAmount(label)}</span>)

export const Input = forwardRef<HTMLInputElement, {}>((props, ref) => {
  track(props)
  return <input ref={ref} />
})

let legacy = function (x: number) {
  return formatAmount(x)
}

function Outer() {
  const inner = () => track(1)
  return inner()
}
"#;

const LANGUAGES: &[(&str, &str)] = &[
    ("tsx", "Picker.tsx"),
    ("typescript", "picker.ts"),
    ("jsx", "Picker.jsx"),
    ("javascript", "picker.js"),
];

// TS-only syntax (type annotations, generics) is stripped for the JS grammars.
fn source_for(language: &str) -> String {
    if matches!(language, "tsx" | "typescript") {
        return COMPONENTS_TSX.to_owned();
    }
    COMPONENTS_TSX
        .replace(": { value: number }", "")
        .replace(": { label: string }", "")
        .replace("<HTMLInputElement, {}>", "")
        .replace("(x: number)", "(x)")
}

fn source_for_grammar(language: &str) -> String {
    let src = source_for(language);
    if language == "typescript" {
        // JSX is not valid in a `.ts` file.
        return src
            .replace(
                "<button onClick={onClick}>{formatAmount(value)}</button>",
                "formatAmount(value)",
            )
            .replace("<span>{formatAmount(label)}</span>", "formatAmount(label)")
            .replace("<input ref={ref} />", "ref");
    }
    src
}

#[test]
fn a_call_inside_a_module_level_arrow_binding_names_the_binding_as_its_caller() {
    for (language, path) in LANGUAGES {
        let edges = calls(&source_for_grammar(language), path, language);
        assert!(
            call(&edges, "Picker", "formatAmount").is_some(),
            "{language}: {edges:?}"
        );
    }
}

#[test]
fn a_call_inside_a_memo_or_forward_ref_wrapper_names_the_binding_as_its_caller() {
    for (language, path) in LANGUAGES {
        let edges = calls(&source_for_grammar(language), path, language);
        assert!(
            call(&edges, "Badge", "formatAmount").is_some(),
            "{language}: {edges:?}"
        );
        assert!(
            call(&edges, "Input", "track").is_some(),
            "{language}: {edges:?}"
        );
    }
}

#[test]
fn a_call_inside_a_let_bound_function_expression_names_the_binding_as_its_caller() {
    for (language, path) in LANGUAGES {
        let edges = calls(&source_for_grammar(language), path, language);
        assert!(
            call(&edges, "legacy", "formatAmount").is_some(),
            "{language}: {edges:?}"
        );
    }
}

#[test]
fn a_function_bound_inside_another_keeps_the_outer_caller() {
    for (language, path) in LANGUAGES {
        let edges = calls(&source_for_grammar(language), path, language);
        assert!(
            call(&edges, "Picker", "track").is_some(),
            "{language}: {edges:?}"
        );
        assert!(
            call(&edges, "Outer", "track").is_some(),
            "{language}: {edges:?}"
        );
        assert!(
            !edges
                .iter()
                .any(|e| matches!(e.source_name.as_deref(), Some("onClick" | "inner"))),
            "{language}: a nested binding is not a caller: {edges:?}"
        );
    }
}

#[test]
fn a_call_initialising_a_non_function_binding_has_no_caller() {
    for (language, path) in LANGUAGES {
        let edges = calls(&source_for_grammar(language), path, language);
        let compute = edges
            .iter()
            .find(|e| e.target_name == "computeMax")
            .unwrap_or_else(|| panic!("{language}: computeMax keeps its edge: {edges:?}"));
        assert_eq!(compute.source_name, None, "{language}");
    }
}

#[test]
fn every_caller_name_is_the_name_of_a_chunk_in_the_same_file() {
    for (language, path) in LANGUAGES {
        let src = source_for_grammar(language);
        let chunk_names: Vec<String> = SourceParser::parse(&src, path, language)
            .expect("parse")
            .into_iter()
            .filter_map(|c| c.name)
            .collect();
        let edges = calls(&src, path, language);
        for edge in &edges {
            if let Some(source) = &edge.source_name {
                assert!(
                    chunk_names.contains(source),
                    "{language}: caller {source} names no chunk {chunk_names:?}"
                );
            }
        }
    }
}

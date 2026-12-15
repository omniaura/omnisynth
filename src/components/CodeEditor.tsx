import { onMount, onCleanup, createEffect } from "solid-js";
import { Annotation, Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine } from "@codemirror/view";
import { javascript } from "@codemirror/lang-javascript";
import { oneDark } from "@codemirror/theme-one-dark";
import { defaultKeymap } from "@codemirror/commands";
import { projectHistory } from "../lib/history";

const projectUpdate = Annotation.define<boolean>();

interface CodeEditorProps {
  code: () => string;
  onCodeChange: (code: string) => void;
  onEvaluate?: () => void;
  placeholder?: string;
  label: string;
}

export default function CodeEditor(props: CodeEditorProps) {
  const editability = new Compartment();
  const editorMode = (busy: boolean) => [EditorView.editable.of(!busy), EditorState.readOnly.of(busy)];
  let containerRef: HTMLDivElement | undefined;
  let editorView: EditorView | undefined;

  onMount(() => {
    if (!containerRef) return;

    const updateListener = EditorView.updateListener.of((update) => {
      if (update.docChanged && !update.transactions.some((transaction) => transaction.annotation(projectUpdate))) {
        props.onCodeChange(update.state.doc.toString());
      }
    });

    // Ctrl/Cmd+Enter to evaluate
    const evalKeymap = keymap.of([
      {
        key: "Mod-Enter",
        run: () => {
          props.onEvaluate?.();
          return true;
        },
      },
    ]);

    const startState = EditorState.create({
      doc: props.code(),
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        editability.of(editorMode(projectHistory.busy())),
        EditorState.transactionFilter.of((transaction) =>
          transaction.docChanged && !transaction.annotation(projectUpdate) && (projectHistory.busy() || transaction.newDoc.length > 32000)
            ? [] : transaction),
        javascript(),
        oneDark,
        keymap.of(defaultKeymap),
        evalKeymap,
        updateListener,
        EditorView.theme({
          "&": {
            height: "100%",
            fontSize: "14px",
          },
          ".cm-scroller": {
            overflow: "auto",
            fontFamily: "'JetBrains Mono', 'Fira Code', monospace",
          },
          ".cm-content": {
            caretColor: "#fff",
          },
          "&.cm-focused .cm-cursor": {
            borderLeftColor: "#fff",
          },
        }),
      ],
    });

    editorView = new EditorView({
      state: startState,
      parent: containerRef,
    });

  });

  onCleanup(() => {
    editorView?.destroy();
  });

  createEffect(() => {
    const busy = projectHistory.busy();
    editorView?.dispatch({ effects: editability.reconfigure(editorMode(busy)) });
  });

  // Sync code from props (for AI-generated code)
  createEffect(() => {
    const newCode = props.code();
    if (editorView && editorView.state.doc.toString() !== newCode) {
      editorView.dispatch({
        annotations: projectUpdate.of(true),
        changes: {
          from: 0,
          to: editorView.state.doc.length,
          insert: newCode,
        },
      });
    }
  });

  return (
    <div class="code-editor" aria-busy={projectHistory.busy()}>
      <div class="editor-header">
        <span class="editor-label">{props.label}</span>
        <span class="editor-hint">Ctrl+Enter to run</span>
      </div>
      <div ref={containerRef} class="editor-container" />
    </div>
  );
}


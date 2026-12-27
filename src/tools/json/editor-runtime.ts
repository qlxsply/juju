import { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor/editor/editor.api.js";
import "monaco-editor/editor/contrib/folding/browser/folding.js";
import "monaco-editor/editor/contrib/find/browser/findController.js";
import "monaco-editor/editor/contrib/suggest/browser/suggestController.js";
import "monaco-editor/language/json/monaco.contribution.js";
import "./monaco";

loader.config({ monaco });
export { default as Editor, DiffEditor } from "@monaco-editor/react";

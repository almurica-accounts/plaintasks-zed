mod extra;

use lazy_static::lazy_static;
use regex::Regex;
use std::collections::HashMap;
use std::sync::Arc;
use tower_lsp::jsonrpc::Result;
use tower_lsp::lsp_types::*;
use tower_lsp::{Client, LanguageServer, LspService, Server};

lazy_static! {
    static ref PENDING_PATTERN: Regex = Regex::new(r"^(\s*)☐\s+(.*)$").unwrap();
    static ref DONE_PATTERN: Regex = Regex::new(r"^(\s*)✔\s+(.*)$").unwrap();
    static ref CANCELLED_PATTERN: Regex = Regex::new(r"^(\s*)✘\s+(.*)$").unwrap();
    static ref DONE_TAG: Regex = Regex::new(r"\s*@done\([^)]+\)").unwrap();
    static ref CANCELLED_TAG: Regex = Regex::new(r"\s*@cancelled\([^)]+\)").unwrap();
    static ref TAG_PATTERN: Regex = Regex::new(r"@(\w+)").unwrap();
}

#[derive(Debug)]
struct DocumentState {
    content: String,
}

struct Backend {
    client: Client,
    documents: Arc<tokio::sync::RwLock<HashMap<String, DocumentState>>>,
    resolve_gen: Arc<tokio::sync::Mutex<u64>>,
    resolve_notify: Arc<tokio::sync::Notify>,
}

impl Backend {
    fn new(client: Client) -> Self {
        Self {
            client,
            documents: Arc::new(tokio::sync::RwLock::new(HashMap::new())),
            resolve_gen: Arc::new(tokio::sync::Mutex::new(0)),
            resolve_notify: Arc::new(tokio::sync::Notify::new()),
        }
    }

    fn get_current_timestamp() -> String {
        chrono::Local::now().format("%y-%m-%d %H:%M").to_string()
    }

    fn get_line_at_position(&self, content: &str, position: Position) -> Option<(String, usize, usize)> {
        let lines: Vec<&str> = content.lines().collect();
        if position.line as usize >= lines.len() {
            return None;
        }
        let line = lines[position.line as usize].to_string();
        let line_start = lines[..position.line as usize]
            .iter()
            .map(|l| l.len() + 1)
            .sum();
        let line_end = line_start + line.len();
        Some((line, line_start, line_end))
    }
}

#[tower_lsp::async_trait]
impl LanguageServer for Backend {
    async fn initialize(&self, _: InitializeParams) -> Result<InitializeResult> {
        Ok(InitializeResult {
            capabilities: ServerCapabilities {
                text_document_sync: Some(TextDocumentSyncCapability::Kind(
                    TextDocumentSyncKind::FULL,
                )),
                completion_provider: Some(CompletionOptions {
                    trigger_characters: Some(vec!["@".to_string()]),
                    ..Default::default()
                }),
                code_action_provider: Some(CodeActionProviderCapability::Simple(true)),
                ..Default::default()
            },
            ..Default::default()
        })
    }

    async fn initialized(&self, _: InitializedParams) {
        self.client
            .log_message(MessageType::INFO, "PlainTasks LSP initialized")
            .await;

        let client = self.client.clone();
        let documents = self.documents.clone();
        let generation = self.resolve_gen.clone();
        let notify = self.resolve_notify.clone();
        tokio::spawn(async move {
            loop {
                notify.notified().await;
                let mine = *generation.lock().await;
                tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                if *generation.lock().await != mine {
                    continue;
                }
                let snapshot = documents
                    .read()
                    .await
                    .iter()
                    .map(|(uri, doc)| (uri.clone(), doc.content.clone()))
                    .collect::<Vec<_>>();
                for (uri, content) in snapshot {
                    let mut edits = Vec::new();
                    if let Some(routed) = extra::resolve_routing(&content) {
                        let line_count = content.lines().count() as u32;
                        edits.push(TextEdit {
                            range: Range {
                                start: Position { line: 0, character: 0 },
                                end: Position { line: line_count, character: 0 },
                            },
                            new_text: routed,
                        });
                    } else {
                        for (line_number, line) in content.lines().enumerate() {
                            if let Some(resolved) = extra::resolve_line_all(line) {
                                edits.push(TextEdit {
                                    range: Range {
                                        start: Position {
                                            line: line_number as u32,
                                            character: 0,
                                        },
                                        end: Position {
                                            line: line_number as u32,
                                            character: u32::MAX,
                                        },
                                    },
                                    new_text: resolved,
                                });
                            }
                        }
                    }
                    if edits.is_empty() {
                        continue;
                    }
                    let Ok(url) = uri.parse::<Url>() else {
                        continue;
                    };
                    let edit = WorkspaceEdit {
                        changes: Some(HashMap::from([(url, edits)])),
                        ..Default::default()
                    };
                    if let Err(error) = client.apply_edit(edit).await {
                        client
                            .log_message(
                                MessageType::WARNING,
                                format!("auto-resolve failed: {error}"),
                            )
                            .await;
                    }
                }
            }
        });
    }

    async fn did_open(&self, params: DidOpenTextDocumentParams) {
        let uri = params.text_document.uri.to_string();
        let content = params.text_document.text;

        self.documents.write().await.insert(
            uri,
            DocumentState { content },
        );
        self.resolve_notify.notify_one();
    }

    async fn did_change(&self, params: DidChangeTextDocumentParams) {
        let uri = params.text_document.uri.clone();
        let uri_key = uri.to_string();
        let Some(change) = params.content_changes.first() else {
            return;
        };
        let content = change.text.clone();
        if let Some(doc) = self.documents.write().await.get_mut(&uri_key) {
            doc.content = content.clone();
        }

        // Debounce rewrites so completion and backspacing aren't interrupted
        // mid-edit; the resolver runs once typing has settled.
        {
            let mut generation = self.resolve_gen.lock().await;
            *generation = generation.wrapping_add(1);
        }
        self.resolve_notify.notify_one();
        let _ = uri_key;
    }

    async fn did_close(&self, params: DidCloseTextDocumentParams) {
        let uri = params.text_document.uri.to_string();
        self.documents.write().await.remove(&uri);
    }

    async fn completion(&self, params: CompletionParams) -> Result<Option<CompletionResponse>> {
        let uri = params.text_document_position.text_document.uri.to_string();
        let documents = self.documents.read().await;

        if let Some(doc) = documents.get(&uri) {
            // Extract all existing tags from the document
            let mut tags = std::collections::HashSet::new();
            for cap in TAG_PATTERN.captures_iter(&doc.content) {
                if let Some(tag) = cap.get(1) {
                    tags.insert(tag.as_str().to_string());
                }
            }

            // Common tags to suggest
            let common_tags = vec![
                "today", "tomorrow", "tonight", "yesterday",
                "next_week", "next_month", "next_year",
                "next_monday", "next_tuesday", "next_wednesday",
                "next_thursday", "next_friday", "next_saturday", "next_sunday",
                "end_of_week", "end_of_month",
                "in_3_days", "in_2_weeks",
                "due", "section", "project",
                "high", "medium", "low", "critical",
                "cancelled", "started", "est", "lasted",
                "blocked", "waiting", "legacy_upstream_tag",
                "specialized_agent_test_tag",
            ];

            for tag in common_tags {
                tags.insert(tag.to_string());
            }

            let mut items: Vec<CompletionItem> = tags
                .into_iter()
                .map(|tag| CompletionItem {
                    label: format!("@{}", tag),
                    kind: Some(CompletionItemKind::KEYWORD),
                    insert_text: Some(tag),
                    ..Default::default()
                })
                .collect();

            // Accepting @done should complete the task in one atomic edit,
            // instead of the live rewriter firing while the user is typing.
            let line_number = params.text_document_position.position.line as usize;
            let symbol_edit = doc.content.lines().nth(line_number).and_then(|line| {
                let indent = line.chars().take_while(|ch| ch.is_whitespace()).count();
                let symbol = line.chars().nth(indent)?;
                if symbol == '☐' || symbol == '✘' {
                    Some(TextEdit {
                        range: Range {
                            start: Position {
                                line: line_number as u32,
                                character: indent as u32,
                            },
                            end: Position {
                                line: line_number as u32,
                                character: (indent + 1) as u32,
                            },
                        },
                        new_text: "✔".to_string(),
                    })
                } else {
                    None
                }
            });
            let timestamp = chrono::Local::now().format("%y-%m-%d %H:%M").to_string();
            items.push(CompletionItem {
                label: "@done".to_string(),
                kind: Some(CompletionItemKind::KEYWORD),
                insert_text: Some(format!("done({})$0", timestamp)),
                insert_text_format: Some(InsertTextFormat::SNIPPET),
                filter_text: Some("@done".to_string()),
                additional_text_edits: symbol_edit.map(|edit| vec![edit]),
                ..Default::default()
            });

            return Ok(Some(CompletionResponse::Array(items)));
        }

        Ok(None)
    }

    async fn code_action(&self, params: CodeActionParams) -> Result<Option<CodeActionResponse>> {
        let uri = params.text_document.uri.to_string();
        let position = params.range.start;
        let documents = self.documents.read().await;

        if let Some(doc) = documents.get(&uri) {
            if let Some((line, _line_start, _line_end)) = self.get_line_at_position(&doc.content, position) {
                let mut actions = Vec::new();

                // Archive completed/cancelled tasks
                if DONE_PATTERN.is_match(&line)
                    || CANCELLED_PATTERN.is_match(&line)
                    || line.trim_end().eq_ignore_ascii_case("Archive:")
                {
                    if let Some(updated) = extra::archive_completed(&doc.content) {
                        let line_count = doc.content.lines().count() as u32;
                        actions.push(CodeActionOrCommand::CodeAction(CodeAction {
                            title: "Archive completed tasks".to_string(),
                            kind: Some(CodeActionKind::REFACTOR),
                            edit: Some(WorkspaceEdit {
                                changes: Some(HashMap::from([(
                                    params.text_document.uri.clone(),
                                    vec![TextEdit {
                                        range: Range {
                                            start: Position { line: 0, character: 0 },
                                            end: Position { line: line_count, character: 0 },
                                        },
                                        new_text: updated,
                                    }],
                                )])),
                                ..Default::default()
                            }),
                            ..Default::default()
                        }));
                    }
                }

                // Check for pending task
                if PENDING_PATTERN.is_match(&line) {
                    // Mark as Done
                    if let Some(caps) = PENDING_PATTERN.captures(&line) {
                        let indent = caps.get(1).map_or("", |m| m.as_str());
                        let content = caps.get(2).map_or("", |m| m.as_str());
                        let new_line = format!("{}✔ {} @done({})", indent, content, Self::get_current_timestamp());

                        actions.push(CodeActionOrCommand::CodeAction(CodeAction {
                            title: "Mark as Done".to_string(),
                            kind: Some(CodeActionKind::QUICKFIX),
                            is_preferred: Some(true),
                            edit: Some(WorkspaceEdit {
                                changes: Some(HashMap::from([(
                                    params.text_document.uri.clone(),
                                    vec![TextEdit {
                                        range: Range {
                                            start: Position { line: position.line, character: 0 },
                                            end: Position { line: position.line, character: u32::MAX },
                                        },
                                        new_text: new_line,
                                    }],
                                )])),
                                ..Default::default()
                            }),
                            ..Default::default()
                        }));
                    }

                    // Mark as Cancelled
                    if let Some(caps) = PENDING_PATTERN.captures(&line) {
                        let indent = caps.get(1).map_or("", |m| m.as_str());
                        let content = caps.get(2).map_or("", |m| m.as_str());
                        let new_line = format!("{}✘ {} @cancelled({})", indent, content, Self::get_current_timestamp());

                        actions.push(CodeActionOrCommand::CodeAction(CodeAction {
                            title: "Mark as Cancelled".to_string(),
                            kind: Some(CodeActionKind::QUICKFIX),
                            edit: Some(WorkspaceEdit {
                                changes: Some(HashMap::from([(
                                    params.text_document.uri.clone(),
                                    vec![TextEdit {
                                        range: Range {
                                            start: Position { line: position.line, character: 0 },
                                            end: Position { line: position.line, character: u32::MAX },
                                        },
                                        new_text: new_line,
                                    }],
                                )])),
                                ..Default::default()
                            }),
                            ..Default::default()
                        }));
                    }
                }

                // Check for done task
                if DONE_PATTERN.is_match(&line) {
                    if let Some(caps) = DONE_PATTERN.captures(&line) {
                        let indent = caps.get(1).map_or("", |m| m.as_str());
                        let content = caps.get(2).map_or("", |m| m.as_str());
                        let content_clean = DONE_TAG.replace_all(content, "").trim().to_string();
                        let new_line = format!("{}☐ {}", indent, content_clean);

                        actions.push(CodeActionOrCommand::CodeAction(CodeAction {
                            title: "Revert to Pending".to_string(),
                            kind: Some(CodeActionKind::QUICKFIX),
                            is_preferred: Some(true),
                            edit: Some(WorkspaceEdit {
                                changes: Some(HashMap::from([(
                                    params.text_document.uri.clone(),
                                    vec![TextEdit {
                                        range: Range {
                                            start: Position { line: position.line, character: 0 },
                                            end: Position { line: position.line, character: u32::MAX },
                                        },
                                        new_text: new_line,
                                    }],
                                )])),
                                ..Default::default()
                            }),
                            ..Default::default()
                        }));
                    }
                }

                // Check for cancelled task
                if CANCELLED_PATTERN.is_match(&line) {
                    if let Some(caps) = CANCELLED_PATTERN.captures(&line) {
                        let indent = caps.get(1).map_or("", |m| m.as_str());
                        let content = caps.get(2).map_or("", |m| m.as_str());
                        let content_clean = CANCELLED_TAG.replace_all(content, "").trim().to_string();
                        let new_line = format!("{}☐ {}", indent, content_clean);

                        actions.push(CodeActionOrCommand::CodeAction(CodeAction {
                            title: "Revert to Pending".to_string(),
                            kind: Some(CodeActionKind::QUICKFIX),
                            is_preferred: Some(true),
                            edit: Some(WorkspaceEdit {
                                changes: Some(HashMap::from([(
                                    params.text_document.uri.clone(),
                                    vec![TextEdit {
                                        range: Range {
                                            start: Position { line: position.line, character: 0 },
                                            end: Position { line: position.line, character: u32::MAX },
                                        },
                                        new_text: new_line,
                                    }],
                                )])),
                                ..Default::default()
                            }),
                            ..Default::default()
                        }));
                    }
                }

                // Check if line is NOT a todo and NOT a project - offer to convert
                let is_todo = PENDING_PATTERN.is_match(&line) ||
                              DONE_PATTERN.is_match(&line) ||
                              CANCELLED_PATTERN.is_match(&line);
                let is_project = line.trim_end().ends_with(':');

                if !is_todo && !is_project {
                    // New tasks use tab indentation.
                    let indent = extra::tabs(extra::indent_level(&line));

                    // Get content after indentation
                    let content = line.trim_start();

                    // Create new line with todo symbol
                    let new_line = if content.is_empty() {
                        format!("{}☐ ", indent)
                    } else {
                        format!("{}☐ {}", indent, content)
                    };

                    actions.push(CodeActionOrCommand::CodeAction(CodeAction {
                        title: "Convert to Todo item".to_string(),
                        kind: Some(CodeActionKind::REFACTOR),
                        is_preferred: Some(true),
                        edit: Some(WorkspaceEdit {
                            changes: Some(HashMap::from([(
                                params.text_document.uri.clone(),
                                vec![TextEdit {
                                    range: Range {
                                        start: Position { line: position.line, character: 0 },
                                        end: Position { line: position.line, character: u32::MAX },
                                    },
                                    new_text: new_line,
                                }],
                            )])),
                            ..Default::default()
                        }),
                        ..Default::default()
                    }));
                }

                // Resolve date keywords in the whole document
                if let Some(updated) = extra::resolve_file_dates(&doc.content) {
                    let line_count = doc.content.lines().count() as u32;
                    actions.push(CodeActionOrCommand::CodeAction(CodeAction {
                        title: "Resolve date keywords in file".to_string(),
                        kind: Some(CodeActionKind::REFACTOR),
                        edit: Some(WorkspaceEdit {
                            changes: Some(HashMap::from([(
                                params.text_document.uri.clone(),
                                vec![TextEdit {
                                    range: Range {
                                        start: Position { line: 0, character: 0 },
                                        end: Position { line: line_count, character: 0 },
                                    },
                                    new_text: updated,
                                }],
                            )])),
                            ..Default::default()
                        }),
                        ..Default::default()
                    }));
                }

                // Always offer "Insert New Todo Below" action
                // Maintain nesting level using tab indentation.
                let indent = extra::tabs(extra::indent_level(&line));

                actions.push(CodeActionOrCommand::CodeAction(CodeAction {
                    title: "Insert new Todo item below".to_string(),
                    kind: Some(CodeActionKind::REFACTOR),
                    edit: Some(WorkspaceEdit {
                        changes: Some(HashMap::from([(
                            params.text_document.uri.clone(),
                            vec![TextEdit {
                                range: Range {
                                    start: Position { line: position.line + 1, character: 0 },
                                    end: Position { line: position.line + 1, character: 0 },
                                },
                                new_text: format!("{}☐ \n", indent),
                            }],
                        )])),
                        ..Default::default()
                    }),
                    ..Default::default()
                }));

                if !actions.is_empty() {
                    return Ok(Some(actions));
                }
            }
        }

        Ok(None)
    }

    async fn shutdown(&self) -> Result<()> {
        Ok(())
    }
}

#[tokio::main]
async fn main() {
    let stdin = tokio::io::stdin();
    let stdout = tokio::io::stdout();

    let (service, socket) = LspService::new(|client| Backend::new(client));
    Server::new(stdin, stdout, socket).serve(service).await;
}

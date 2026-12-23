import type { ToolRegistry, ToolResult } from './tools';
import { validateToolArguments } from './toolValidation';

/** Owns tool name/argument validation and dispatch, keeping AgentLoop focused on orchestration. */
export class ToolDispatcher {
  constructor(private readonly registry: ToolRegistry) {}

  async dispatch(
    name: string,
    rawArgs: unknown,
    signal: AbortSignal,
    toolCallId?: string
  ): Promise<ToolResult> {
    const call = validateToolArguments(name, rawArgs);
    switch (call.name) {
      case 'list_workspace_files':
        return call.args.depth !== undefined
          ? this.registry.listFiles(
              call.args.glob,
              call.args.limit,
              call.args.offset,
              call.args.depth
            )
          : this.registry.listFiles(call.args.glob, call.args.limit, call.args.offset);
      case 'read_file': {
        const hasExtra =
          call.args.startLine !== undefined ||
          call.args.endLine !== undefined ||
          call.args.lineNumbers !== undefined;
        return hasExtra
          ? this.registry.readFile(call.args.path, call.args.limit, call.args.offset, {
              startLine: call.args.startLine,
              endLine: call.args.endLine,
              lineNumbers: call.args.lineNumbers,
            })
          : this.registry.readFile(call.args.path, call.args.limit, call.args.offset);
      }
      case 'read_files':
        return this.registry.readFiles(call.args.paths);
      case 'get_active_editor_context':
        return call.args.path
          ? this.registry.readFile(call.args.path)
          : this.registry.getActiveEditorContext();
      case 'search_workspace': {
        const hasOptions =
          call.args.isRegex !== undefined ||
          call.args.caseSensitive !== undefined ||
          call.args.wholeWord !== undefined ||
          call.args.contextLines !== undefined ||
          call.args.filesOnly !== undefined;
        return hasOptions
          ? this.registry.searchWorkspace(
              call.args.query,
              call.args.glob,
              call.args.limit,
              call.args.offset,
              {
                isRegex: call.args.isRegex,
                caseSensitive: call.args.caseSensitive,
                wholeWord: call.args.wholeWord,
                contextLines: call.args.contextLines,
                filesOnly: call.args.filesOnly,
              }
            )
          : this.registry.searchWorkspace(
              call.args.query,
              call.args.glob,
              call.args.limit,
              call.args.offset
            );
      }
      case 'propose_file_edit':
        return this.registry.proposeFileEdit(
          call.args.path,
          call.args.edits,
          call.args.createContent,
          call.args.summary,
          signal
        );
      case 'create_folder':
        return this.registry.createFolder(call.args.path, call.args.summary, signal);
      case 'delete_file':
        return this.registry.deleteFile(call.args.path, call.args.summary, signal);
      case 'delete_folder':
        return this.registry.deleteFolder(call.args.path, call.args.summary, signal);
      case 'move_path':
        return this.registry.movePath(
          call.args.sourcePath,
          call.args.destinationPath,
          call.args.summary,
          call.args.overwrite,
          signal
        );
      case 'git_manager':
        return this.registry.gitManager(call.args, signal);
      case 'run_terminal_command':
        return this.registry.runCommand(
          call.args.command,
          call.args.reason,
          signal,
          call.args.path,
          toolCallId,
          call.args.timeoutMs
        );
      case 'websearch':
        return this.registry.webSearch(call.args, signal);
      case 'fetch_public_url':
        return this.registry.fetchPublicUrl(call.args, signal);
      case 'websearch_health':
        return this.registry.websearchHealth(call.args, signal);
      case 'ask_question':
        return this.registry.askQuestion(call.args, signal);
      case 'memory_manager':
        return this.registry.memoryManager(call.args);
    }
  }
}

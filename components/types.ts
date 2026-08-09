export interface Citation {
  slug: string;
  verified: boolean;
  title?: string;
  permalink?: string;
  kind: 'gmail' | 'drive' | 'person' | 'application' | 'other';
}

export interface ToolCall {
  name: string;
  args: Record<string, unknown>;
  ms: number;
  isError: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations?: Citation[];
  toolCalls?: ToolCall[];
  sourcesTouched?: string[];
  refused?: boolean;
  truncated?: boolean;
  error?: string;
  streaming?: boolean;
}

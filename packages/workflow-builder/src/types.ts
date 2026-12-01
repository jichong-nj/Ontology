import type { RuleCondition } from '@ontology/ontology-core';

export type WorkflowNodeType = 'trigger' | 'action' | 'function' | 'fork' | 'join' | 'llm' | 'loop' | 'subgraph' | 'human';
export type WorkflowStatus = 'draft' | 'active';
export type WorkflowRunStatus = 'running' | 'waiting' | 'succeeded' | 'failed';

export interface WorkflowNode {
  id: string;
  type: WorkflowNodeType;
  position: { x: number; y: number };
  config: Record<string, unknown>;
}

export interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
  branch?: 'true' | 'false';
  label?: string;
}

export interface WorkflowGraph {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export interface WorkflowDefinition {
  apiName: string;
  displayName: string;
  description?: string;
  status: WorkflowStatus;
  graph: WorkflowGraph;
  version: number;
  publishedVersion?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface WorkflowVersion {
  id: string;
  workflowApiName: string;
  version: number;
  displayName?: string;
  graph: WorkflowGraph;
  createdAt: string;
}

export interface WorkflowNodeRun {
  nodeId: string;
  type: WorkflowNodeType;
  status: 'succeeded' | 'failed' | 'skipped' | 'waiting';
  startedAt: string;
  durationMs: number;
  output?: unknown;
  error?: string;
}

export interface WorkflowRun {
  id: string;
  workflowApiName: string;
  workflowVersion: number;
  status: WorkflowRunStatus;
  triggerContext: Record<string, unknown>;
  nodeRuns: WorkflowNodeRun[];
  error?: string;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  context?: Record<string, unknown>;
  graph?: WorkflowGraph;
  waitingNode?: string;
}

export interface HumanNodeConfig {
  title: string;
  description?: string;
  assigneeRole?: string;
}

export interface WorkflowTriggerContext {
  objectType?: string;
  objectRid?: string;
  patch?: Record<string, unknown>;
  items?: Array<Record<string, unknown>>;
  vars?: Record<string, unknown>;
}

export interface ForkConfig {
  condition?: RuleCondition;
  conditionFunction?: string;
  params?: Record<string, unknown>;
}

export interface ActionNodeConfig {
  actionApiName: string;
  params?: Record<string, unknown>;
}

export interface FunctionNodeConfig {
  function: string;
  params?: Record<string, unknown>;
}

export interface LlmNodeConfig {
  prompt: string;
  systemPrompt?: string;
  model?: string;
}

export interface SubgraphNodeConfig {
  workflowApiName: string;
}

export interface LoopNodeConfig {
  source: 'items' | 'query';
  objectType?: string;
  limit?: number;
  operation: 'action' | 'function';
  actionApiName?: string;
  function?: string;
  params?: Record<string, unknown>;
}

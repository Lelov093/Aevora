/** Fixed browser-safe Memory records for the first keyless page preview. */

import { MemoryEvidenceId, MemoryId } from '../types.ts'
import type { MemoryItem } from '../types.ts'

/** Stable fixture snapshot used until the page receives a Remote provider. */
export const KEYLESS_MEMORY_FIXTURES: readonly MemoryItem[] = [
  {
    memoryId: MemoryId('memory-language-001'), revision: 1, kind: 'fact', content: '用户主要使用中文交流',
    scope: { kind: 'user' }, admissionState: 'accepted', epistemicState: 'asserted', validityState: 'current',
    storageTier: 'hot', recallState: 'enabled', deletionState: 'active', pinned: true,
    importance: 0.8, retentionPolicy: { kind: 'persistent' }, relations: [], revisionHistory: [],
    sourceEvidence: [{ evidenceId: MemoryEvidenceId('evidence-language-001'), sourceKind: 'user-confirmation',
      sourceRef: 'user-confirmation:memory-language-001', capturedAt: 1763200000000, confirmationMethod: 'explicit-user' }],
    confirmedAt: 1763200000000, createdAt: 1763200000000, updatedAt: 1763200000000, policyVersion: 'memory-v1',
  },
  {
    memoryId: MemoryId('memory-style-001'), revision: 1, kind: 'preference', content: '用户偏好简洁、直接的界面和回答',
    scope: { kind: 'user' }, applicability: '产品界面和普通交流', admissionState: 'accepted', epistemicState: 'asserted', validityState: 'current',
    storageTier: 'hot', recallState: 'enabled', deletionState: 'active', pinned: false,
    importance: 0.5, retentionPolicy: { kind: 'persistent' }, relations: [], revisionHistory: [],
    sourceEvidence: [{ evidenceId: MemoryEvidenceId('evidence-style-001'), sourceKind: 'user-confirmation',
      sourceRef: 'user-confirmation:memory-style-001', capturedAt: 1763200001000, confirmationMethod: 'explicit-user' }],
    confirmedAt: 1763200001000, createdAt: 1763200001000, updatedAt: 1763200001000, policyVersion: 'memory-v1',
  },
  {
    memoryId: MemoryId('memory-action-001'), revision: 1, kind: 'constraint', content: '未经明确授权，不自动向外部服务发送消息',
    scope: { kind: 'workspace', id: 'workspace-aevora' }, admissionState: 'accepted', epistemicState: 'asserted', validityState: 'current',
    storageTier: 'hot', recallState: 'enabled', deletionState: 'active', pinned: true,
    importance: 1, retentionPolicy: { kind: 'persistent' }, relations: [], revisionHistory: [],
    sourceEvidence: [{ evidenceId: MemoryEvidenceId('evidence-action-001'), sourceKind: 'user-confirmation',
      sourceRef: 'user-confirmation:memory-action-001', capturedAt: 1763200002000, confirmationMethod: 'explicit-user' }],
    confirmedAt: 1763200002000, createdAt: 1763200002000, updatedAt: 1763200002000, policyVersion: 'memory-v1',
  },
]

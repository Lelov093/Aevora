/** Locale-owned text for the Feishu test receipt. */

/** English dictionary and interpolation fields for the receipt. */
export const en = {
  created: 'Feishu message created', rejected: 'Feishu refused the message',
  unknown: 'Feishu message outcome unknown', undispatched: 'Feishu message not dispatched',
  verify: 'Check this code in the original Feishu chat before taking any further action. The test will not resend the message.',
  recipient: 'Recipient', testCode: 'Test code', operation: 'Operation ID', message: 'Feishu message ID',
  reason: 'Feishu error code', createdAt: 'Created at (UTC)', observedAt: 'Recorded at (UTC)',
}

/** Keys used in the turn footer. */
export type ReceiptKey = keyof typeof en

/** Simplified Chinese dictionary for the receipt. */
export const zh: Record<ReceiptKey, string> = {
  created: '飞书消息已创建', rejected: '飞书已拒绝发送', unknown: '飞书消息结果未知', undispatched: '飞书消息未派发',
  verify: '请在原飞书私聊中核对验收码，再决定下一步。测试不会自动重发',
  recipient: '接收方', testCode: '验收码', operation: '操作号', message: '飞书消息 ID',
  reason: '飞书错误码', createdAt: '创建时间（UTC）', observedAt: '记录时间（UTC）',
}

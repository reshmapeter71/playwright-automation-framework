import type { TestInfo } from '@playwright/test';

export type TestInfoStub = Pick<TestInfo, 'annotations' | 'attachments' | 'attach'>;

/** Minimal `TestInfo` double that records annotations and attachments in memory. */
export function createTestInfoStub(): TestInfoStub {
  const stub: TestInfoStub = {
    annotations: [],
    attachments: [],
    attach: async (name, options) => {
      stub.attachments.push({
        name,
        contentType: options?.contentType ?? 'application/octet-stream',
        ...(options?.body !== undefined
          ? { body: Buffer.isBuffer(options.body) ? options.body : Buffer.from(options.body) }
          : {}),
      });
    },
  };
  return stub;
}

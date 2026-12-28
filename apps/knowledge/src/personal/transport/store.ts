import { Redacted } from "effect";

import { owns } from "./contract.ts";
import type { ApprovedBinding, PageFrame } from "./contract.ts";

interface StoredRecord {
  readonly sequence: number;
  readonly content: Redacted.Redacted<string>;
}

export const createStore = (binding: ApprovedBinding) => {
  let cursor = 0;
  const history: StoredRecord[] = [];

  const stage = (page: PageFrame, after: number, head: number) => {
    if (page.items.some((item) => !owns(binding, item))) {
      return { error: "WrongSource" } as const;
    }
    const expectedCursor = after + page.items.length;
    if (
      page.nextCursor !== expectedCursor ||
      expectedCursor > head ||
      page.hasMore !== expectedCursor < head ||
      (page.hasMore && page.items.length === 0) ||
      page.items.some((item, index) => item.sequence !== after + index + 1)
    ) {
      return { error: "IncompleteHistory" } as const;
    }
    return {
      records: page.items.map(({ content, sequence }) => ({
        content: Redacted.make(content),
        sequence,
      })),
    };
  };

  return {
    commit: (nextCursor: number, records: readonly StoredRecord[]) => {
      for (const record of records) {
        history.push(record);
      }
      cursor = nextCursor;
    },
    cursor: () => cursor,
    snapshot: () => ({
      cursor,
      records: history.map(({ content, sequence }) => ({
        content: Redacted.make(Redacted.value(content)),
        sequence,
      })),
    }),
    stage,
  };
};

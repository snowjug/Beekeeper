import { useCallback } from 'react';
import { InlineNotice, type NoticeTone } from '../../ui/InlineNotice';

export interface Result {
  readonly tone: NoticeTone;
  readonly text: string;
}

/** What came of a press, shown by what was pressed and brought into view when it is drawn or says another thing. (jsdom has no `scrollIntoView`.) */
export function Revealed({ said }: { said: Result }) {
  const reveal = useCallback(
    (node: HTMLDivElement | null): void => {
      // A callback for each text: a new one is brought into view again.
      if (node === null || said.text === '' || typeof node.scrollIntoView !== 'function') return;
      node.scrollIntoView({ block: 'nearest' });
    },
    [said.text],
  );
  return (
    <div ref={reveal}>
      <InlineNotice tone={said.tone} live>
        {said.text}
      </InlineNotice>
    </div>
  );
}

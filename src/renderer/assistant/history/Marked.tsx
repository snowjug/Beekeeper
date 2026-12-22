import { Fragment } from 'react';
import { markWords } from '@shared/hive/extras/timeline';

/** A text with the words of the search marked. The marks are pieces of the text that are put in as text, so that nothing that was typed or said is ever read as markup. */
export function Marked({ text, words }: { text: string; words: readonly string[] }) {
  return (
    <>
      {markWords(text, words).map((part, index) =>
        part.match ? (
          <mark key={index} className="rounded-sm bg-accent/25 text-inherit">
            {part.text}
          </mark>
        ) : (
          <Fragment key={index}>{part.text}</Fragment>
        ),
      )}
    </>
  );
}

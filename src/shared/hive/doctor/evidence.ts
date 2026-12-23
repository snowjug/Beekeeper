/**
 * The evidence of a diagnosis: what was measured or found, each as a record with an id, and a finding that cites only ids that the book handed out.
 * So that a recommendation always says what led to it, and what it says can be looked up: a rule cannot cite what was not recorded, and a record
 * cannot be changed once it was cited (the same id with other words is a mistake of the rule, and is refused).
 */
import { plain } from './text';

export const RECORD_KINDS = [
  'metric',
  'program',
  'startup',
  'service',
  'event',
  'crash',
  'network',
  'probe',
] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];

/** What an id is made of: lower case letters, digits and "." "-" "_", beginning with a letter, so that it can stand in a sentence and in a file name. */
export const RECORD_ID = /^[a-z][a-z0-9._-]{0,63}$/;

/** How long the words of a record may be: one line each, a label and a value. */
export const MAX_LABEL_CHARS = 80;
export const MAX_VALUE_CHARS = 160;

/** The most records that one diagnosis may hold: more is a rule that cites without end, and a mistake. */
export const MAX_RECORDS = 400;

export interface EvidenceRecord {
  id: string;
  kind: RecordKind;
  /** What it is, in a few words: "Memory in use". */
  label: string;
  /** What was found, as a person reads it: "93% (14.8 of 15.9 GB)". Numbers and names that were made plain. */
  value: string;
  /** Epoch milliseconds when it was measured. */
  at: number;
}

export type EvidenceInput = EvidenceRecord;

export class EvidenceBook {
  private readonly byId = new Map<string, EvidenceRecord>();

  /**
   * Records what was found and returns its id. The words are made one plain line and cut. The same record again (the same words) is the same id; an id
   * that is already used for other words, an id that is not an id, and more records than a diagnosis may hold are mistakes of the rule that cites.
   */
  cite(input: EvidenceInput): string {
    if (!RECORD_ID.test(input.id)) throw new Error(`"${input.id}" is not the id of a record`);
    if (!RECORD_KINDS.includes(input.kind))
      throw new Error(`"${input.kind}" is not a kind of record`);
    const record: EvidenceRecord = {
      id: input.id,
      kind: input.kind,
      label: plain(input.label, MAX_LABEL_CHARS),
      value: plain(input.value, MAX_VALUE_CHARS),
      at: input.at,
    };
    const known = this.byId.get(record.id);
    if (known !== undefined) {
      if (
        known.kind === record.kind &&
        known.label === record.label &&
        known.value === record.value
      ) {
        return known.id;
      }
      throw new Error(`The record "${record.id}" was already made, with other words`);
    }
    if (this.byId.size >= MAX_RECORDS) throw new Error('A diagnosis may not hold so many records');
    this.byId.set(record.id, record);
    return record.id;
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }

  get(id: string): EvidenceRecord | undefined {
    return this.byId.get(id);
  }

  /** The records, in the order in which they were made. */
  records(): EvidenceRecord[] {
    return [...this.byId.values()];
  }

  get size(): number {
    return this.byId.size;
  }
}

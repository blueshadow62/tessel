export type ID = number;
export type Slot = number; // day * maxPeriods + period, 0-based
export type ISODate = string; // YYYY-MM-DD
export type Time = string; // HH:mm

export interface Project {
  schemaVersion: 1;
  revision: number;
  effectiveFrom: ISODate;
  school: School;
  teachers: Teacher[];
  classes: SchoolClass[];
  subjects: Subject[];
  rooms: Room[];
  assignments: Assignment[];
  lessons: Lesson[];
  changes: Change[];
}

export interface School {
  name: string;
  year: number;
  semester: 1 | 2;
  start: ISODate;
  end: ISODate;
  days: 5 | 6;
  maxPeriods: number;
  lunchAfter: number;
  periods: { start: Time; end: Time }[];
  holidays: ISODate[];
}

export interface Teacher {
  id: ID;
  name: string;
  blocked: Slot[];
}

export interface SchoolClass {
  id: ID;
  grade: number;
  number: number;
  track?: string;
  homeroom?: ID;
  blocked: Slot[];
}

export interface Subject {
  id: ID;
  short: string;
  official: string;
  neisCode?: string;
  blocked: Slot[];
}

export interface Room {
  id: ID;
  name: string;
  blocked: Slot[];
}

export interface Part {
  subject: ID;
  teachers: ID[];
  classes: ID[];
  rooms: ID[];
  group?: string;
}

export interface Assignment {
  id: ID;
  parts: Part[];
  hours: number;
  blocks: number[];
}

export interface Lesson {
  id: ID;
  assignment: ID;
  duration: number;
  slot: Slot | null;
  pinned: boolean;
}

export interface Occurrence {
  date: ISODate;
  period: number;
  lesson: ID;
  offset: number;
  parts: Part[];
}

export interface Change {
  id: ID;
  type: "swap" | "cancel" | "substitute" | "makeup" | "room";
  before: Occurrence[];
  after: Occurrence[];
  paid?: boolean; // true = paid makeup, false = unpaid makeup
  reason: string;
  createdAt: string;
  reverses?: ID;
}

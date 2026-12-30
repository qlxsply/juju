export interface Header {
  name: string;
  icon: string;
  color: string;
}
export interface Entry {
  id: string;
  description: string | null;
  header: Header | null;
  diskRevision: string | null;
}
export interface Field {
  id: string;
  label: string;
  role: string;
  kind: string;
  value: string | null;
  plaintext?: boolean;
  reference: string | null;
  hidden: boolean;
  reauth: boolean;
  searchable: boolean;
  defaultLogin: boolean;
  defaultPassword: boolean;
  retain?: string;
  display?: string;
  risk?: boolean;
  choices?: string[];
}
interface BaseRow {
  id: string;
  created: string;
  updated: string;
  fields: Field[];
}
export interface Service extends BaseRow {
  kind: "service";
  parent: null;
  props: { type: string; name: string; description: string };
}
export interface Account extends BaseRow {
  kind: "account";
  parent: string;
  props: { status: "正常" | "弃用" | "注销" };
}
export type Row = Service | Account;
export interface Content {
  created: string;
  updated: string;
  description: string;
  nodes: Row[];
}
export interface Opened {
  formatVersion: number;
  documentHandle: string;
  id: string;
  header: Header;
  diskRevision: string;
  draftAvailable: boolean;
  data: Content;
}
export type Selection =
  | { root: string; field?: never; whole?: never }
  | { field: string; root?: never; whole?: never }
  | { whole: true; field?: never; root?: never };

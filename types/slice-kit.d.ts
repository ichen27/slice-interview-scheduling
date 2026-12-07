// Slice OS's kit, as this app's screens use it. Slice OS supplies the real one at the app's own
// address; this only tells the type checker what is there (platform/src/app-shape/kit/index.tsx).
declare module "@slice/kit" {
  import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from "react";
  export interface Me {
    id: string;
    name: string;
    manager: boolean;
    powers: string[];
    app?: { id: string; name: string };
    slice?: string;
  }
  export function Page(props: { title: string; actions?: ReactNode; fill?: boolean; children?: ReactNode }): ReactNode;
  export function Section(props: { title?: string; children?: ReactNode }): ReactNode;
  export function Button(props: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: "primary" | "secondary" }): ReactNode;
  export function Field(
    props: Omit<InputHTMLAttributes<HTMLInputElement>, "onChange" | "value"> & { label: string; note?: string; value: string; onChange: (value: string) => void },
  ): ReactNode;
  export function TextArea(
    props: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "onChange" | "value"> & { label: string; note?: string; value: string; onChange: (value: string) => void },
  ): ReactNode;
  export function Select(props: {
    label: string;
    note?: string;
    value: string;
    onChange: (value: string) => void;
    options: readonly (string | { value: string; label: string })[];
  }): ReactNode;
  export function Notice(props: { kind?: "note" | "error"; children?: ReactNode }): ReactNode;
  export function Badge(props: { kind?: "neutral" | "active" | "pending"; children?: ReactNode }): ReactNode;
  export function Rows(props: { children?: ReactNode }): ReactNode;
  export function Row(props: { label: string; children?: ReactNode }): ReactNode;
  export function Person(props: { name: string; picture?: string | null; size?: number }): ReactNode;
  export function Tabs(props: { label: string; tabs: readonly { id: string; label: string }[]; value: string; onChange: (id: string) => void }): ReactNode;
  export function Empty(props: { title: string; children?: ReactNode }): ReactNode;
  export function Dialog(props: { open: boolean; title: string; onClose: () => void; children?: ReactNode }): ReactNode;
  export function Link(props: { to: string; children?: ReactNode }): ReactNode;
  export function go(address: string): void;
  export function useScreen(): string;
  export function useMe(): Me | null;
  export function useStored<T>(name: string, start: T): [T, (next: T) => void];
  export function track(name: string): void;
}

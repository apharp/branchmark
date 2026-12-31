/** What an AI app may do, as a person chooses it. */
export type Power = "read" | "edit" | "files";
interface Allowed { access: "read" | "edit"; files: boolean }
export const powerOf = (power: Power): Allowed => ({ access: power === "read" ? "read" : "edit", files: power === "files" });
export const powerText = ({ access, files }: Allowed) => (files ? "can read, edit, move and delete" : access === "edit" ? "can read and edit" : "can only read");

export function PowerChoice({ value, readOnly, onChange }: { value: Power; /** The person can only read this vault. */ readOnly: boolean; onChange: (power: Power) => void }) {
  const choice = (power: Power, name: string, about?: string) => (
    <label><input type="radio" name="access" checked={readOnly ? power === "read" : value === power} disabled={readOnly && power !== "read"} onChange={() => onChange(power)} /><span><strong>{name}</strong>{about && <span>{about}</span>}</span></label>
  );
  return <>{choice("read", "Read and search")}{choice("edit", "Read, create and edit", "Every edit is in the history and can be undone.")}{choice("files", "Also move and delete", "It can rename and move notes and folders, and put them in the trash. Only a person can empty the trash.")}</>;
}

/** How long an app may go on, as offered to a person. */
export const DAYS: [string, number | null][] = [["30 days", 30], ["90 days", 90], ["1 year", 365], ["Never", null]];

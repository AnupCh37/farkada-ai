import { useLanguage } from "@/components/LanguageProvider";

interface SearchableStopInputProps {
  id: string;
  listId: string;
  stops: string[];
  value: string;
  onChange: (value: string) => void;
}

function escapePatternValue(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export default function SearchableStopInput({
  id,
  listId,
  stops,
  value,
  onChange,
}: SearchableStopInputProps) {
  const { t } = useLanguage();
  const pattern = stops.map(escapePatternValue).join("|");

  return (
    <>
      <input
        id={id}
        type="text"
        list={listId}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        pattern={pattern || undefined}
        title={t("Choose a stop from the suggestions.", "सुझावमध्येबाट एउटा स्थान छान्नुहोस्।")}
        autoComplete="off"
        className="w-full p-2 border rounded-lg text-slate-900"
        required
      />
      <datalist id={listId}>
        {stops.map((stop) => <option key={stop} value={stop} />)}
      </datalist>
    </>
  );
}

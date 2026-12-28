/** Teksty interfejsu. Zasady pisania: DESIGN.md, sekcja „Teksty”. */
export const pl = {
  app: {
    name: 'Audytor',
    skipToContent: 'Przejdź do treści',
    tagline: 'Test przychodów: księgi, próba, faktury i arkusz roboczy.',
    emptyState: 'Nie ma jeszcze żadnego zlecenia. Tworzenie zleceń pojawi się w kolejnej wersji.',
  },
  engine: {
    loading: 'Uruchamianie silnika…',
    ready: (version: string) => `Silnik gotowy, wersja ${version}.`,
    error: 'Nie udało się uruchomić silnika. Odśwież stronę. Jeśli błąd wróci, zgłoś go.',
  },
} as const;

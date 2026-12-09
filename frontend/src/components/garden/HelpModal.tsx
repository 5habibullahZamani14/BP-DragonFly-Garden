import { useState, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Info, Search, X } from "lucide-react";

export interface HelpSection {
  id: string;
  title: string;
  content: React.ReactNode;
  searchText?: string;
}

interface HelpModalProps {
  title: string;
  sections: HelpSection[];
  version?: string;
  triggerLabel?: string;
  triggerClassName?: string;
}

export const createHelpSection = (
  t: (key: string) => string,
  id: string,
  key: string,
): HelpSection => {
  const title = t(`${key}.title`);
  const body = t(`${key}.body`);
  return {
    id,
    title,
    content: <div className="space-y-3" dangerouslySetInnerHTML={{ __html: body }} />,
    searchText: `${title} ${body}`,
  };
};

export const HelpModal = ({
  title,
  sections,
  version,
  triggerLabel,
  triggerClassName,
}: HelpModalProps) => {
  const [searchQuery, setSearchQuery] = useState("");
  const { t } = useTranslation();

  const filteredSections = useMemo(() => {
    if (!searchQuery.trim()) return sections;
    const query = searchQuery.trim().toLocaleLowerCase();
    return sections.filter((section) =>
      `${section.title} ${section.searchText || ""} ${typeof section.content === "string" ? section.content : ""}`
        .toLocaleLowerCase()
        .includes(query)
    );
  }, [searchQuery, sections]);

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          id="global-help-btn"
          variant="ghost"
          size={triggerLabel ? "default" : "icon"}
          className={`rounded-full bg-white/70 hover:bg-white shadow-sm border border-gray-200 ${triggerClassName || ""}`}
          title={t("ui.informationHelp")}
          aria-label={triggerLabel ? undefined : t("ui.informationHelp")}
        >
          <Info className="h-6 w-6 text-blue-600" />
          {triggerLabel && <span>{triggerLabel}</span>}
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[90vh] max-w-3xl flex-col overflow-hidden rounded-3xl border-0 p-0 shadow-2xl">
        <DialogHeader className="shrink-0 rounded-t-3xl rounded-b-none border-0 border-b border-blue-100 bg-gradient-to-br from-blue-50 via-white to-indigo-50 px-5 py-5 pr-14 sm:px-7 sm:pr-16">
          <div className="flex items-center justify-between">
            <DialogTitle className="flex items-center gap-3 text-xl font-bold text-slate-900 sm:text-2xl">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-blue-600 text-white shadow-md shadow-blue-200">
                <Info className="h-5 w-5" />
              </span>
              {t("ui.instructionGuideTitle", { title })}
            </DialogTitle>
            {version && (
              <span className="hidden rounded-full bg-white/80 px-3 py-1 text-xs font-medium text-slate-500 sm:inline-flex">
                {version}
              </span>
            )}
          </div>
          <DialogDescription className="mt-2 text-sm leading-relaxed text-slate-600">
            {t("ui.helpDescription")}
          </DialogDescription>
          <div className="relative mt-4">
            <label className="sr-only" htmlFor="help-guide-search">{t("ui.searchInstructions")}</label>
            <Search aria-hidden="true" className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input
              id="help-guide-search"
              placeholder={t("ui.searchInstructions")}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="h-11 rounded-xl border-blue-100 bg-white pl-10 pr-11 shadow-sm focus-visible:ring-blue-500"
            />
            {searchQuery && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("ui.clearHelpSearch")}
                onClick={() => setSearchQuery("")}
                className="absolute right-1 top-1/2 h-9 w-9 -translate-y-1/2 rounded-lg text-slate-500 hover:bg-blue-50"
              >
                <X className="h-4 w-4" />
              </Button>
            )}
          </div>
          <p role="status" aria-live="polite" className="mt-2 text-xs text-slate-500">
            {t("ui.helpTopicCount", { count: filteredSections.length, total: sections.length })}
          </p>
        </DialogHeader>
        
        <div className="min-h-0 flex-1 overflow-y-auto bg-white px-5 py-3 sm:px-7 sm:py-4">
          {filteredSections.length === 0 ? (
            <div className="mx-auto my-6 max-w-md rounded-2xl border border-dashed border-slate-200 bg-slate-50 px-6 py-8 text-center">
              <Search className="mx-auto mb-3 h-6 w-6 text-slate-400" aria-hidden="true" />
              <p className="font-semibold text-slate-700">{t("ui.noInstructionsFound", { query: searchQuery })}</p>
              <p className="mt-1 text-sm text-slate-500">{t("ui.helpSearchTip")}</p>
            </div>
          ) : (
            <Accordion type="single" collapsible className="w-full">
              {filteredSections.map((section) => (
                <AccordionItem key={section.id} value={section.id} className="border-b-slate-100">
                  <AccordionTrigger className="py-4 text-left font-semibold text-slate-800 hover:text-blue-700 hover:no-underline">
                    {section.title}
                  </AccordionTrigger>
                  <AccordionContent className="break-words pb-5 text-sm leading-relaxed text-slate-600 prose prose-sm max-w-none prose-blue prose-headings:font-semibold prose-li:my-1">
                    {section.content}
                  </AccordionContent>
                </AccordionItem>
              ))}
            </Accordion>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};

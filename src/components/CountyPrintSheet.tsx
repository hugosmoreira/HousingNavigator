import type { ReactNode } from 'react';
import type { CountySheet, SheetLine } from '../utils/countySheet';

/**
 * The county page as one printed sheet. It is hidden on screen and shown only
 * on paper (or in "Save as PDF"). Black text, no cards, phone numbers written
 * out. The day of printing is on it, because a sheet on a wall gets old.
 */
export default function CountyPrintSheet({ sheet, printedOn, sponsorLine }: {
  sheet: CountySheet;
  printedOn: string;
  /** "Free in Klamath County thanks to ...", when the county has a sponsor. */
  sponsorLine?: string;
}) {
  return (
    <div className="hidden print:block text-black text-[11pt] leading-snug" data-print-sheet>
      <p className="text-[9pt]">Housing Navigator · {sheet.pageAddress}</p>
      <p className="mt-1 text-[20pt] font-bold leading-tight font-headline">{sheet.title}</p>
      <p className="mt-1 text-[9pt]">
        Printed on {printedOn}. Help changes. Call before you go, and ask if the program is still open.
      </p>

      <Block title="Call first">
        {sheet.firstCalls.length > 0
          ? <Lines lines={sheet.firstCalls} />
          : <p>Call 211. They can tell you who to call in this county.</p>}
      </Block>

      <Block title="Housing waiting lists">
        {sheet.waitlists.length > 0 ? (
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-black text-[9pt]">
                <th className="py-0.5 pr-2 font-bold">Waiting list</th>
                <th className="py-0.5 pr-2 font-bold">Status</th>
                <th className="py-0.5 font-bold">We checked on</th>
              </tr>
            </thead>
            <tbody>
              {sheet.waitlists.map((waitlist, index) => (
                <tr key={`${waitlist.name}-${index}`} className="border-b border-neutral-300 align-top break-inside-avoid">
                  <td className="py-0.5 pr-2">{waitlist.name}</td>
                  <td className="py-0.5 pr-2 whitespace-nowrap">{waitlist.status}</td>
                  <td className="py-0.5 whitespace-nowrap">{waitlist.checked ?? 'No date'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p>We have no waiting list for this county yet.</p>}
        {sheet.moreWaitlists > 0 && (
          <p className="mt-1 text-[9pt]">
            {sheet.moreWaitlists} more waiting {sheet.moreWaitlists === 1 ? 'list is' : 'lists are'} on the website.
          </p>
        )}
      </Block>

      <div className="grid grid-cols-2 gap-x-8">
        <Block title="Rent help">
          {sheet.rentHelp.length > 0 ? <Lines lines={sheet.rentHelp} /> : <p>No local listing yet. Call 211.</p>}
        </Block>
        <Block title="Shelter">
          {sheet.shelter.length > 0 ? <Lines lines={sheet.shelter} /> : <p>No local listing yet. Call 211.</p>}
        </Block>
      </div>

      {sheet.statewide.length > 0 && (
        <Block title="Statewide lines">
          <Lines lines={sheet.statewide} />
        </Block>
      )}

      <p className="mt-4 border-t border-black pt-2 text-[9pt]">
        For the full list and today's status, go to <span className="font-bold">{sheet.pageAddress}</span>.
        Housing Navigator is a free public directory. It is not a housing provider and does not take applications.
      </p>
      {sponsorLine && <p className="mt-1 text-[9pt] font-bold" data-print-sponsor>{sponsorLine}</p>}
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mt-3 break-inside-avoid">
      <p className="mb-1 border-b border-black text-[12pt] font-bold font-headline">{title}</p>
      {children}
    </div>
  );
}

function Lines({ lines }: { lines: SheetLine[] }) {
  return (
    <ul>
      {lines.map((item, index) => (
        <li key={`${item.name}-${index}`} className="flex justify-between gap-4 border-b border-neutral-300 py-0.5">
          <span>{item.name}</span>
          <span className="whitespace-nowrap font-bold">{item.phone}</span>
        </li>
      ))}
    </ul>
  );
}

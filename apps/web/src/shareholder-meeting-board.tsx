import {
  shareholderMeetingStateLabel,
  type PublicShareholderMeeting,
} from "@nyarsborsen/shared";
import "./shareholder-meetings.css";

export function PublicShareholderMeetings({
  meetings,
  companies,
  className = "",
}: Readonly<{
  meetings: readonly PublicShareholderMeeting[];
  companies: readonly { id: string; name: string }[];
  className?: string;
}>) {
  const open = meetings.filter(({ state }) => state === "open");
  const latestClosed = meetings.find(({ state }) => state === "closed");
  const visible = latestClosed ? [...open, latestClosed] : open;
  if (visible.length === 0) return null;
  const companyNames = new Map(
    companies.map((company) => [company.id, company.name]),
  );

  return (
    <section
      className={`optional-event-board shareholder-meeting-board ${className}`.trim()}
      aria-labelledby="shareholder-meetings-heading"
    >
      <h2 id="shareholder-meetings-heading">Aktieägarstämmor</h2>
      <ul className="optional-event-list">
        {visible.map((meeting) => (
          <li key={meeting.id} className="optional-event-card">
            <div>
              <strong>{meeting.title}</strong>
              <span className="optional-event-kind">
                {shareholderMeetingStateLabel(meeting.state)}
              </span>
            </div>
            <p className="optional-event-companies">
              {companyNames.get(meeting.companyId) ?? meeting.companyName}
            </p>
            <p>{meeting.description}</p>
            {meeting.state === "closed" && meeting.result && (
              <p className="shareholder-meeting-result">
                Resultat: {meeting.result.yes} ja · {meeting.result.no} nej ·{" "}
                {meeting.result.abstain} avstår · {meeting.result.totalVotes} av{" "}
                {meeting.result.eligibleCount} röstade
              </p>
            )}
            {meeting.state === "closed" && !meeting.result && (
              <p>Resultatet är inte offentligt.</p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

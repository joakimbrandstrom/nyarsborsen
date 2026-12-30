import type { PublicCompany } from "@nyarsborsen/shared/lobby";

export function CompanySelect({
  companies,
}: Readonly<{ companies: readonly PublicCompany[] }>) {
  return (
    <label>
      Bolag{" "}
      <select name="companyId" required defaultValue="">
        <option value="">Välj bolag</option>
        {companies.map((company) => (
          <option key={company.id} value={company.id}>
            {company.name}
          </option>
        ))}
      </select>
    </label>
  );
}

export type Issue = { section: string; field: string; message: string; player?: number | string };
export type Validation = { errors: Issue[]; warnings: Issue[] };
export type CourtDate = { date: string; slot: "am" | "pm" | "day" };

/** A person in charge of the club. Each one with an email can open the club's portal. */
export type Manager = { name: string; role: string; phone: string; email: string };

export type Club = {
  id: number;
  name: string;
  acronym: string;
  email: string;
  phone: string;
  municipality: string;
  address: string;
  zip: string;
  founded: string;
  website: string;
  facebook: string;
  instagram: string;
  presidentName: string;
  presidentPhone: string;
  presidentEmail: string;
  contactName: string;
  contactRole: string;
  contactPhone: string;
  contactEmail: string;
  managers: Manager[];
  /** Stored as "Nombre (#HEX)", like a team's uniform colors. */
  shirtColor: string;
  numberColor: string;
  pantsColor: string;
  insuranceCompany: string;
  insuranceNumber: string;
  insuranceExpiry: string;
  courtName: string;
  courtAddress: string;
  courtMunicipality: string;
  courtMaps: string;
  courtIndoor: boolean;
  courtScoreboard: boolean;
  courtNotes: string;
  courtDates: string | CourtDate[];
  comments: string;
  logoName: string;
  termsAccepted: boolean;
  state: string;
  review: "new" | "verified" | "";
  lastLogin: string;
};

/** One row of the public club directory behind the "Mi club" search. */
export type DirectoryClub = {
  id: number;
  name: string;
  acronym: string;
  municipality: string;
  state: "pending" | "active";
  review: "new" | "verified";
  /** False for clubs preloaded from the ACB's 2026 lists that nobody has activated yet (no access email). */
  claimed: boolean;
  emailHint: string;
  /** Masked emails of every encargado who can open the club's portal. */
  emailHints: string[];
  profile: { missing: number; recommended: number; items: string[] };
  teams: { total: number; draft: number; changes: number; submitted: number; approved: number };
};

export type TeamSummary = {
  id: number;
  name: string;
  program: string;
  category: number;
  gender: string;
  division: string;
  teamName: string;
  coachName: string;
  coachLic: string;
  state: "draft" | "submitted" | "changes" | "approved";
  playerCount: number;
  completion: number;
  total: number;
  amountPaid: number;
  adminFeedback: string;
  submittedOn: string;
  paymentPlan: string;
};

export type Team = TeamSummary & {
  shirtColor: string;
  numberColor: string;
  pantsColor: string;
  coachPhone: string;
  coachEmail: string;
  coachCert: string;
  coachCardName: string;
  coachShorts: boolean;
  coachWaist: string;
  asstName: string;
  asstPhone: string;
  asstEmail: string;
  asstLic: string;
  asstCert: string;
  asstCardName: string;
  asstShorts: boolean;
  asstWaist: string;
  scorerName: string;
  scorerPhone: string;
  scorerEmail: string;
  scorerLic: string;
  scorerCert: string;
  scorerCardName: string;
  managerName: string;
  managerPhone: string;
  managerEmail: string;
  coachOtherTeam: string;
  schedulePref: string;
  fee: number;
  extraFee: number;
  shortsFee: number;
  uniformSummary: string;
  /** Bumped by the server on every save (two devices editing the same team). */
  rev: number;
  certify: boolean;
  canResend?: boolean;
  certifyName: string;
  certifyOn: string;
  notes: string;
};

export type Player = {
  id?: number;
  key: string;
  sequence?: number;
  number: string;
  firstName: string;
  lastName: string;
  name?: string;
  birthdate: string;
  phone: string;
  town: string;
  school: string;
  grade: string;
  guardianName: string;
  guardianRelation: string;
  guardianPhone: string;
  guardianEmail: string;
  consent: boolean;
  consentName: string;
  consentOn?: string;
  shirtSize: string;
  pantsSize: string;
  birthCertName?: string;
  photoName?: string;
  eligibility?: string;
};

export type TeamPayload = {
  team: Team;
  players: Player[];
  validation: Validation;
  otherTeams: TeamSummary[];
};

export type MePayload = { club: Club; teams: TeamSummary[]; clubValidation: Validation; /** Email of the encargado signed in on this device. */ me?: string };

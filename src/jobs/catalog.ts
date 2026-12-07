// What jobs exist, which industry each belongs to and what they pay. The rules themselves are in the sims.
import './forklift';
import './mower';

export interface JobInfo {
  id: string;
  industry: string;
  title: string;
  blurb: string;
  keys: string;
}
export const JOB_INFO: ReadonlyArray<JobInfo> = [
  { id: 'forklift', industry: 'Construction', title: 'Forklift operator', blurb: 'Move steel, brick and lumber from the yard and the racks into the delivery bays. Damaged loads and crashes cost you.', keys: 'W/S drive · A/D steer · R lift · F lower' },
  { id: 'mower', industry: 'Landscaping', title: 'Lawn mowing', blurb: 'Mow the whole lawn on a ride-on mower before time runs out, without mowing the flower beds or sprinklers or driving into the pond.', keys: 'W/S drive · A/D turn · Space blades' },
];
export const jobInfo = (id: string): JobInfo | undefined => JOB_INFO.find((j) => j.id === id);

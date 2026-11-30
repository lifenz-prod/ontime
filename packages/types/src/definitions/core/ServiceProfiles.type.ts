export type ServiceProfile = {
  id: string;
  name: string;
  /**
   * Milliseconds between this service and the first. Where the services are
   * generated it is what they are shifted by; where the rundown already holds
   * them it records the gap the source stated.
   */
  offset: number;
};

export type ServiceProfiles = {
  /** Block that begins the master service section; entries before it are rehearsal */
  boundaryBlockId: string | null;
  /** Ordered service instances; the first (offset 0) is the authored master, the rest are generated */
  services: ServiceProfile[];
  /**
   * Whether the services after the first are generated from it by shifting the
   * master section in time. False where the rundown already holds every service,
   * which is what a source that states each service's own times -- a Planning
   * Center plan -- imports. Undefined reads as true, so a project written before
   * this existed keeps mirroring.
   */
  mirrored?: boolean;
};

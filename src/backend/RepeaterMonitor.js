import { RemoteNodeDidNotAnswerError } from './CompanionRadioLink.js';

const STATUS_READ_INTERVAL_MS = 30 * 60 * 1000;
const MINIMUM_TIME_BETWEEN_READS_AFTER_RECONNECT_MS = 5 * 60 * 1000;
const PASSWORD_MAXIMUM_BYTE_COUNT = 15;
const NEIGHBOUR_SEARCH_COMMAND_LINE = 'discover.neighbors';
const NEIGHBOUR_SEARCH_REQUEST_COUNT = 2;
const WAIT_FOR_ANSWERS_OF_NEIGHBOURS_MS = 20000;
const COMMAND_REFUSED_ANSWER_PATTERN = /^(err|unknown)/i;

const waitMilliseconds = (milliseconds) => new Promise((resolve) => { setTimeout(resolve, milliseconds); });

// Reads the status of the repeater of the user: one time after the login, then at a fixed interval. Each read
// sends packets on the mesh, so the monitor reads only for a repeater that the user logged in to.
export class RepeaterMonitor {
  constructor({ radioLink, passwordStore, reportChangedState }) {
    this.radioLink = radioLink;
    this.passwordStore = passwordStore;
    this.reportChangedState = reportChangedState;
    this.repeaterPublicKey = null;
    this.isRadioConnected = false;
    this.isLoggingIn = false;
    this.isReadingStatus = false;
    this.isSearchingForNeighbours = false;
    this.hasPlannedStatusReadOnThisConnection = false;
    this.lastStatusReadStartedAtMs = null;
    this.nextStatusReadTimer = null;
    // The number changes when the repeater changes or the user logs out. A read that started before then drops its result.
    this.monitoredLoginNumber = 0;
    this.forgetValuesThatTheRepeaterGave();
  }

  forgetValuesThatTheRepeaterGave() {
    this.hasAdminRights = null;
    this.status = null;
    this.statusReadAtMs = null;
    this.sensorReadings = [];
    this.neighbours = [];
    this.totalNeighbourCount = null;
    this.neighboursReadAtMs = null;
    this.neighbourSearchProblem = null;
    this.statusRequestCount = 0;
    this.statusAnswerCount = 0;
    this.problem = null;
  }

  buildStateForUserInterface() {
    const repeaterPublicKey = this.repeaterPublicKey;
    return {
      repeaterPublicKey,
      hasLogin: Boolean(repeaterPublicKey) && this.passwordStore.hasPasswordForRepeater(repeaterPublicKey),
      keepsPasswordAfterRestart: Boolean(repeaterPublicKey) && this.passwordStore.keepsPasswordAfterRestartForRepeater(repeaterPublicKey),
      canKeepPasswordAfterRestart: this.passwordStore.canKeepPasswordAfterRestart(),
      isLoggingIn: this.isLoggingIn,
      isReadingStatus: this.isReadingStatus,
      hasAdminRights: this.hasAdminRights,
      status: this.status,
      statusReadAtMs: this.statusReadAtMs,
      statusReadIntervalMs: STATUS_READ_INTERVAL_MS,
      sensorReadings: this.sensorReadings,
      neighbours: this.neighbours,
      totalNeighbourCount: this.totalNeighbourCount,
      neighboursReadAtMs: this.neighboursReadAtMs,
      isSearchingForNeighbours: this.isSearchingForNeighbours,
      neighbourSearchProblem: this.neighbourSearchProblem,
      statusRequestCount: this.statusRequestCount,
      statusAnswerCount: this.statusAnswerCount,
      problem: this.problem,
    };
  }

  sendStateToUserInterface() {
    this.reportChangedState(this.buildStateForUserInterface());
  }

  // The session calls this after each change of the contacts, the settings or the connection.
  applyRepeaterAndRadioState({ repeaterPublicKey, isRadioConnected }) {
    let hasChangedState = false;
    if (repeaterPublicKey !== this.repeaterPublicKey) {
      this.repeaterPublicKey = repeaterPublicKey;
      this.monitoredLoginNumber += 1;
      this.hasPlannedStatusReadOnThisConnection = false;
      this.lastStatusReadStartedAtMs = null;
      clearTimeout(this.nextStatusReadTimer);
      this.forgetValuesThatTheRepeaterGave();
      hasChangedState = true;
    }
    if (isRadioConnected !== this.isRadioConnected) {
      this.isRadioConnected = isRadioConnected;
      if (!isRadioConnected) {
        this.hasPlannedStatusReadOnThisConnection = false;
        clearTimeout(this.nextStatusReadTimer);
      }
    }
    if (hasChangedState) this.sendStateToUserInterface();
    this.planStatusReadForThisConnection();
  }

  // A connection that drops and returns many times must not send a status request each time. So the first read
  // on a connection waits until some minutes passed since the read before.
  planStatusReadForThisConnection() {
    if (this.hasPlannedStatusReadOnThisConnection || this.isReadingStatus || !this.canReadStatusNow()) return;
    this.hasPlannedStatusReadOnThisConnection = true;
    const waitMs = this.lastStatusReadStartedAtMs === null ? 0 : Math.max(0, this.lastStatusReadStartedAtMs + MINIMUM_TIME_BETWEEN_READS_AFTER_RECONNECT_MS - Date.now());
    clearTimeout(this.nextStatusReadTimer);
    this.nextStatusReadTimer = setTimeout(() => this.readStatusAndScheduleNextRead(), waitMs);
  }

  stopReadingStatus() {
    clearTimeout(this.nextStatusReadTimer);
    this.isRadioConnected = false;
  }

  async logInWithPassword({ password, shouldKeepPasswordAfterRestart }) {
    const repeaterPublicKey = this.repeaterPublicKey;
    if (!repeaterPublicKey) throw new Error('Choose your repeater in the settings first');
    if (!this.isRadioConnected) throw new Error('The radio is not connected');
    if (typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > PASSWORD_MAXIMUM_BYTE_COUNT) throw new Error(`A repeater password has ${PASSWORD_MAXIMUM_BYTE_COUNT} characters at most`);
    if (this.isLoggingIn) throw new Error('A login is in progress');
    this.isLoggingIn = true;
    this.sendStateToUserInterface();
    try {
      const { hasAdminRights } = await this.radioLink.logInToRemoteNode(repeaterPublicKey, password);
      if (repeaterPublicKey !== this.repeaterPublicKey) throw new Error('The repeater in the settings changed during the login');
      this.passwordStore.rememberPasswordForRepeater({ repeaterPublicKey, password, shouldKeepAfterRestart: Boolean(shouldKeepPasswordAfterRestart) });
      this.monitoredLoginNumber += 1;
      this.hasPlannedStatusReadOnThisConnection = false;
      this.lastStatusReadStartedAtMs = null;
      this.hasAdminRights = hasAdminRights;
      this.problem = null;
    } catch (error) {
      if (error instanceof RemoteNodeDidNotAnswerError) throw new Error('The repeater did not answer. The password is wrong or the repeater is out of range.');
      throw error;
    } finally {
      this.isLoggingIn = false;
      this.sendStateToUserInterface();
    }
    this.readStatusAndScheduleNextRead();
    return { hasAdminRights: this.hasAdminRights };
  }

  forgetLoginAndValuesOfRepeater() {
    if (!this.repeaterPublicKey) return;
    this.passwordStore.forgetPasswordForRepeater(this.repeaterPublicKey);
    this.monitoredLoginNumber += 1;
    this.hasPlannedStatusReadOnThisConnection = false;
    this.lastStatusReadStartedAtMs = null;
    clearTimeout(this.nextStatusReadTimer);
    this.forgetValuesThatTheRepeaterGave();
    this.sendStateToUserInterface();
  }

  canReadStatusNow() {
    return Boolean(this.repeaterPublicKey) && this.isRadioConnected && this.passwordStore.hasPasswordForRepeater(this.repeaterPublicKey);
  }

  async readStatusAndScheduleNextRead() {
    if (this.isReadingStatus || !this.canReadStatusNow()) return;
    const repeaterPublicKey = this.repeaterPublicKey;
    const loginNumberAtStart = this.monitoredLoginNumber;
    const isStillTheMonitoredLogin = () => loginNumberAtStart === this.monitoredLoginNumber;
    clearTimeout(this.nextStatusReadTimer);
    this.isReadingStatus = true;
    this.hasPlannedStatusReadOnThisConnection = true;
    this.lastStatusReadStartedAtMs = Date.now();
    this.sendStateToUserInterface();
    try {
      const status = await this.readStatusAndLogInAgainWhenRepeaterIsSilent(repeaterPublicKey, isStillTheMonitoredLogin);
      if (!isStillTheMonitoredLogin()) return;
      this.status = status;
      this.statusReadAtMs = Date.now();
      this.problem = null;
      this.sendStateToUserInterface();
      await this.readSensorReadingsAndNeighbours(repeaterPublicKey, isStillTheMonitoredLogin);
    } catch (error) {
      if (isStillTheMonitoredLogin()) this.problem = error instanceof RemoteNodeDidNotAnswerError ? 'The repeater did not answer' : error?.message ?? String(error);
    } finally {
      this.isReadingStatus = false;
      this.sendStateToUserInterface();
      if (!isStillTheMonitoredLogin()) this.planStatusReadForThisConnection();
      else if (this.isRadioConnected) this.nextStatusReadTimer = setTimeout(() => this.readStatusAndScheduleNextRead(), STATUS_READ_INTERVAL_MS);
    }
  }

  // A repeater answers a status request only from a radio in its access list. A repeater that restarted has
  // lost a guest from the list. So after a silent status request, the monitor logs in again and asks one more time.
  async readStatusAndLogInAgainWhenRepeaterIsSilent(repeaterPublicKey, isStillTheMonitoredLogin) {
    try {
      return await this.requestStatusAndCountAnswer(repeaterPublicKey, isStillTheMonitoredLogin);
    } catch (error) {
      if (!(error instanceof RemoteNodeDidNotAnswerError) || !isStillTheMonitoredLogin()) throw error;
      const { hasAdminRights } = await this.radioLink.logInToRemoteNode(repeaterPublicKey, this.passwordStore.findPasswordForRepeater(repeaterPublicKey));
      if (isStillTheMonitoredLogin()) this.hasAdminRights = hasAdminRights;
      return this.requestStatusAndCountAnswer(repeaterPublicKey, isStillTheMonitoredLogin);
    }
  }

  // The share of requests with an answer tells how often a packet gets lost between the radio and the repeater.
  async requestStatusAndCountAnswer(repeaterPublicKey, isStillTheMonitoredLogin) {
    if (isStillTheMonitoredLogin()) this.statusRequestCount += 1;
    const status = await this.radioLink.readRemoteNodeStatus(repeaterPublicKey);
    if (isStillTheMonitoredLogin()) this.statusAnswerCount += 1;
    return status;
  }

  // A repeater with an old firmware does not answer these two requests. The values from the read before then stay.
  async readSensorReadingsAndNeighbours(repeaterPublicKey, isStillTheMonitoredLogin) {
    const sensorReadings = await this.radioLink.readRemoteNodeSensorReadings(repeaterPublicKey).catch(() => null);
    if (!isStillTheMonitoredLogin()) return;
    if (sensorReadings) {
      this.sensorReadings = sensorReadings;
      this.sendStateToUserInterface();
    }
    const neighbourList = await this.radioLink.readRemoteNodeNeighbours(repeaterPublicKey).catch(() => null);
    if (!isStillTheMonitoredLogin() || !neighbourList) return;
    this.neighbours = neighbourList.neighbours;
    this.totalNeighbourCount = neighbourList.totalNeighbourCount;
    this.neighboursReadAtMs = Date.now();
  }

  // The check of a sent message needs the packet counters at the time of the send, not at the time of the schedule.
  async readStatusOutsideSchedule() {
    if (!this.canReadStatusNow()) throw new Error('Connect the radio and log in to the repeater first');
    const loginNumberAtStart = this.monitoredLoginNumber;
    const isStillTheMonitoredLogin = () => loginNumberAtStart === this.monitoredLoginNumber;
    let status;
    try {
      status = await this.requestStatusAndCountAnswer(this.repeaterPublicKey, isStillTheMonitoredLogin);
    } catch (error) {
      if (isStillTheMonitoredLogin()) this.sendStateToUserInterface();
      throw error;
    }
    if (isStillTheMonitoredLogin()) {
      this.status = status;
      this.statusReadAtMs = Date.now();
      this.problem = null;
      this.sendStateToUserInterface();
    }
    return status;
  }

  // ---- Neighbour search ----

  canSearchForNeighboursNow() {
    return this.canReadStatusNow() && this.hasAdminRights !== false && !this.isSearchingForNeighbours;
  }

  // The repeater adds a neighbour by itself only when it hears an advert with no hop, and it loses the list at
  // a restart. The command makes each repeater in direct range answer at once. The search takes about 45 seconds.
  async askRepeaterToFindNeighboursAndReadList() {
    if (!this.canSearchForNeighboursNow()) return;
    const repeaterPublicKey = this.repeaterPublicKey;
    const loginNumberAtStart = this.monitoredLoginNumber;
    const isStillTheMonitoredLogin = () => loginNumberAtStart === this.monitoredLoginNumber;
    this.isSearchingForNeighbours = true;
    this.neighbourSearchProblem = null;
    this.sendStateToUserInterface();
    try {
      // One request can get no answer, because the answers of the neighbours can collide.
      for (let requestNumber = 0; requestNumber < NEIGHBOUR_SEARCH_REQUEST_COUNT && isStillTheMonitoredLogin(); requestNumber += 1) {
        const { answerText } = await this.radioLink.runCommandLineOnRemoteNode(repeaterPublicKey, NEIGHBOUR_SEARCH_COMMAND_LINE);
        if (COMMAND_REFUSED_ANSWER_PATTERN.test(answerText)) throw new Error('The firmware of the repeater has no neighbour search');
        await waitMilliseconds(WAIT_FOR_ANSWERS_OF_NEIGHBOURS_MS);
      }
      if (!isStillTheMonitoredLogin()) return;
      const neighbourList = await this.radioLink.readRemoteNodeNeighbours(repeaterPublicKey);
      if (!isStillTheMonitoredLogin()) return;
      this.neighbours = neighbourList.neighbours;
      this.totalNeighbourCount = neighbourList.totalNeighbourCount;
      this.neighboursReadAtMs = Date.now();
    } catch (error) {
      if (isStillTheMonitoredLogin()) this.neighbourSearchProblem = error instanceof RemoteNodeDidNotAnswerError ? 'The repeater did not answer. The search needs the admin password.' : error?.message ?? String(error);
    } finally {
      this.isSearchingForNeighbours = false;
      this.sendStateToUserInterface();
    }
  }
}

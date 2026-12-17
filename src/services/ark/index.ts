export {
    FEATURE_ARK_ENABLED,
    ARK_NETWORK,
    ARK_SERVER_URL,
    ARK_VTXO_DUST_SATS,
    ARK_REFRESH_MIN_SATS,
    ARK_ARKOOR_ASSUMED_DAYS,
    ARK_EXIT_RUNWAY_HOURS,
    ARK_SWEEP_MAX_RUNWAY_HOURS,
    ARK_SWEEP_MAX_RUNWAY_BLOCKS,
    ARK_REFRESH_FREE_BAND_MAX_BLOCKS,
    ARK_REFRESH_CHEAP_BAND_MAX_BLOCKS,
    ESPLORA_URL,
    ESPLORA_URLS,
    createArkConfig,
} from './config';

export { ARK_DATADIR, ensureArkDatadir, deleteArkDatadir } from './datadir';

export { resetArkWalletState } from './reset';

export {
    checkArkSeedKeychainConflict,
    readArkSeedPhrase,
    recoverArkWalletFromKeychain,
} from './recover';
export type { ArkRecoveryResult, ArkSeedKeychainConflict } from './recover';

export { restoreArkWalletFromDisk, reopenArkWalletFromCache, ensureArkWalletHandleReady, hasArkDatadir, isTransientArkOpenError } from './restore';
export type { ArkRestoreResult } from './restore';

export { createArkLightningInvoice, getArkAddress, getArkOnchainAddress } from './receive';

export {
    getArkWalletHandle,
    createArkWallet,
    openArkWallet,
    clearArkWalletHandle,
    getArkOnchainHandle,
    ensureArkOnchainHandle,
    getCachedArkMnemonic,
    getLastArkRecoveryReport,
    getLastArkRecoveryOutcome,
} from './walletHandle';
export { ARK_VAULT_EXISTS, offersArkReset } from './createErrors';
export type { ArkLiveState } from './createErrors';
export type { ArkRecoveryOutcome } from './walletHandle';

export { fetchArkBalance, applyExpiredVtxoFilter } from './balance';
export type { ArkBalanceSummary } from './balance';

export { arkOnchainRecoverBlockedMessage, estimateArkOnchainRecover, recoverArkOnchainBoard } from './recoverOnchainBoard';
export type { ArkOnchainRecoverBlocked, ArkOnchainRecoverEstimate, ArkOnchainRecoverResult } from './recoverOnchainBoard';

export { fetchArkVtxos, isVtxoMidRound, sumMidRoundVtxos } from './vtxos';
export type { ArkVtxoView, ArkVtxoList } from './vtxos';

export { tryClaimArkLightningReceives, fetchArkPendingLightningReceives, driveArkPendingLightningSends } from './lightning';
export type { ArkLightningReceiveView } from './lightning';

export { fetchArkHistory } from './history';
export type {
    ArkMovementView,
    ArkMovementKind,
    ArkMovementStatus,
} from './history';

export {
    fetchChainTipHeight,
    getChainTipFetchedAt,
    invalidateChainTipCache,
    blocksToDays,
    AVG_BLOCK_MINUTES,
} from './chainTip';
export { CHAIN_TIP_CACHE_TTL_MS, shouldServeFromCache } from './chainTipCache';
export type { ChainTipCacheEntry } from './chainTipCache';
export { summariseExitPhase, approxDuration } from './exitPhaseSummary';
export type { ExitPhase, ExitPhaseInput, ExitPhaseSummary } from './exitPhaseSummary';

export { syncArkWallet } from './sync';

export {
    AUTO_BACKUP_PATH,
    LEGACY_AUTO_BACKUP_PATH,
    buildArkBackupBlob,
    deleteArkBackupForWallet,
    deleteLocalArkBackup,
    findAutoBackupForRecovery,
    getActiveBackupFingerprint,
    getAutoBackupPath,
    getCachedArkBackupFingerprint,
    getLastLocalBackupNote,
    getICloudBackupPath,
    getICloudBackupPathForFingerprint,
    isICloudBackupAvailable,
    migrateLegacyBackupFile,
    peekBackupHeader,
    ArkRestoreApplyError,
    restoreArkBackupBlob,
    writeArkAutoBackup,
    writeAndVerifyArkBackup,
    writeArkBackupToTempFile,
    clearArkKeyCache,
} from './backup';
export { deriveBackupFingerprint, normalizeMnemonic } from './backupFingerprint';
export { loadArkBackupInstanceId } from './backupInstance';
export type { VerifiedBackupResult, VerifiedBackupDriveOutcome } from './backup';

export {
    configureGoogleDrive,
    isGoogleDriveAvailable,
    isGoogleDriveConnected,
    connectGoogleDrive,
    disconnectGoogleDrive,
    uploadArkBackupToDrive,
    downloadArkBackupFromDrive,
    downloadDriveBackupByFingerprint,
    findDriveBackupByFingerprint,
    deleteDriveBackupByFingerprint,
    deleteLegacyDriveBackup,
    getDriveBackupInfo,
    classifyDriveError,
    messageForDriveError,
} from './googleDrive';
export type { DriveErrorClass } from './googleDrive';

export {
    pickSafBackupFolder,
    getSavedSafBackupFolder,
    clearSavedSafBackupFolder,
    probeSafBackupFolder,
    writeArkBackupToSaf,
    readArkBackupFromSaf,
    readSafBackupByFingerprint,
    findSafBackupByFingerprint,
    listSafBackupFilenames,
    deleteSafBackupByFingerprint,
    deleteLegacySafBackup,
    messageForSafError,
} from './safFolderBackup';
export type { SafBackupOutcome, SafErrorClass, SafFolderStatus } from './safFolderBackup';

export {
    classifyPickedBackupBlob,
    lookupArkBackupInLocalDocuments,
    lookupArkBackupInSafFolder,
    lookupArkBackupOnDrive,
} from './findBackup';
export type { ChannelLookupResult } from './findBackup';

export {
    ArkRefreshInFlightError,
    cancelArkPendingRound,
    estimateArkRefreshFee,
    fetchArkPendingRoundStates,
    fetchArkRoundIntervalSecs,
    fetchArkMinBoardSats,
    maintenanceArkDelegated,
    progressArkPendingRounds,
    refreshArkVtxos,
    refreshArkVtxosAndSync,
    refreshArkVtxosDelegated,
    refreshArkVtxosDelegatedAndSync,
    sweepStaleArkRefreshingVtxos,
} from './refresh';

export {
    getArkCancelling,
    setArkCancelling,
    useArkCancelling,
} from './cancellingState';

export {
    cancelArkExits,
    claimArkExitsToAddress,
    fetchArkExitVtxos,
    fetchClaimableExitVtxos,
    fetchHasPendingExits,
    fetchPendingExitsTotalSats,
    hasActiveArkExitRecords,
    progressArkExits,
    startArkEmergencyExit,
    syncArkExits,
} from './exit';
export type { ArkExitCancelOutcome, ArkExitCancelRefusal } from './exit';
export {
    buildForcedExitNotice,
    classifyExitRecords,
    forcedExitIds,
    isLegacyUserExit,
    pickForcedExitsToNotice,
    pruneStartedExitIds,
    sumExitSats,
} from './forcedExit';
export type { ExitRecordLike, ForcedExitContext, ForcedExitNoticeInput } from './forcedExit';
export { noticeForcedExits } from './forcedExitNotice';
export { driveForcedExits } from './forcedExitDrive';
export type { ForcedExitDriveOutcome } from './forcedExitDrive';
export { assertNotForcedExitVtxos, forcedExitIdsFromStore } from './forcedExitGuard';
export { lockForcedExitVtxos } from './forcedExitLock';
export { acceptServerSpentId, serverSpentIdsWithWalletEvidence, soonestExpiryBlocks } from './serverSpentList';
export { recheckArkServerSpentVtxos } from './serverSpentRecheck';
export type { ServerSpentRecheck } from './serverSpentRecheck';
export { estimateArkOffboardFee, offboardArkVtxos } from './offboard';
export type { ArkOffboardFeeView } from './offboard';
export {
    computeArkExitPlan,
    computeExitFeeReserveSats,
    fetchClaimFeeRateSatPerVb,
    convertToExitFees,
    estimateExitFeeConvert,
    fetchArkExitDriveFeeRate,
    fetchArkExitParams,
    fetchExitFeeRates,
    fetchExitTreeFeeRateSatPerVb,
    fetchFastFeeRateSatPerVb,
    getLastExitFeeDeadlineHeight,
    probeAspReachable,
    computeExitFeeNeedForVtxos,
} from './exitFunding';
export type { ExitFeeReserve, ExitFeeConvertEstimate } from './exitFunding';
export {
    describeExitExclusion,
    exitFeeUrgency,
    normaliseExitFeeRates,
    ratesFromEsploraEstimates,
    refreshFloorBlocks,
    ratesFromMempoolRecommended,
    triageArkExit,
    urgencyFromSlackBlocks,
} from './exitTriage';
export type {
    ExitEconomicPolicy,
    ExitExclusionReason,
    ExitFeeRateTable,
    ExitFeeUrgency,
    ExitTriageEntry,
    ExitTriageResult,
    ExitTriageVtxo,
} from './exitTriage';
export type { ArkRefreshFeeView, ArkRefreshResult, ArkDelegatedRefreshResult } from './refresh';

export { acquireArkPushToken, setArkBackgroundRefreshEnabled } from './backgroundRefresh';

export { saveArkSeedToKeychain } from './seedKeychain';
export type { SaveArkSeedResult } from './seedKeychain';

export { maybeSweepDueArkVtxos, maybeSweepDustArkVtxos } from './foregroundSweep';

export {
    ARK_DUST_SWEEP_MIN_BLOCKS_LEFT,
    ARK_DUST_SWEEP_MIN_TOTAL_SATS,
    buildDustSweepPlan,
} from './dustSweep';
export type { BuildDustSweepInputs, DustSweepPlan, DustSweepVtxoInput } from './dustSweep';

export { barkStateTag, isActiveExit, isSweptExit } from './barkState';

export {
    readTelemetry as readArkBgRefreshTelemetry,
    clearTelemetry as clearArkBgRefreshTelemetry,
} from './backgroundTelemetry';
export type {
    ArkBgRefreshTrigger,
    ArkBgRefreshOutcome,
    ArkBgRefreshTelemetryEntry,
} from './backgroundTelemetry';

export {
    ensureBgNotificationPermission,
    areBgNotificationsEnabled,
    scheduleVtxoExpiryWarnings,
    cancelVtxoExpiryWarnings,
    scheduleVtxoStuckSwapWarnings,
    cancelVtxoStuckSwapWarnings,
    scheduleArkExitReadyNotice,
    cancelArkExitReadyNotice,
} from './backgroundNotifications';

export { formatBlocksUntil, formatExitCollectWait } from './expiry';

export { registerArkNotificationTapHandler } from './notificationHandler';

export {
    classifyArkDestination,
    estimateArkSendFee,
    executeArkSend,
    isArkSendIndeterminate,
    labelForDestinationKind,
} from './send';
export type {
    ArkDestination,
    ArkDestinationKind,
    ArkSendFeeView,
    ArkSendResult,
} from './send';

export {
    arkErrorText,
    arkNetworkFaultMessage,
    describeArkFailure,
    classifyArkNetworkFault,
} from './networkFault';
export type { ArkNetworkFault } from './networkFault';

export {
    MIN_USEFUL_FUNDING_SATS,
    buildExitFundingSources,
    hasUsableExitFundingSource,
} from './exitFundingSources';
export type {
    ExitFundingSource,
    ExitFundingSourceId,
    ExitFundingSourceState,
} from './exitFundingSources';

export { planExitFunding } from './exitFundingPlan';
export type { ExitFundingPlan, ExitFundingPlanInput } from './exitFundingPlan';
export { fundExitFeesFromCoinos } from './exitFundingCoinos';
export type {
    CoinosExitFundingDeps,
    CoinosExitFundingRequest,
    CoinosExitFundingResult,
} from './exitFundingCoinos';

export { decideExitClaimBatch } from './exitClaimBatch';
export { decideExitDrivePlan } from './exitDriveCadence';
export { decideExitReadyNotice } from './exitReadyNotice';
export type { ExitReadyNoticeInput, ExitReadyNoticeDecision } from './exitReadyNotice';
export type { ExitDriveSnapshot, ExitDrivePhase, ExitDriveAction, ExitDrivePlan } from './exitDriveCadence';
export type { ExitClaimBatchInput, ExitClaimBatchDecision } from './exitClaimBatch';

export { resolveExitReserveTarget } from './exitReserveTarget';

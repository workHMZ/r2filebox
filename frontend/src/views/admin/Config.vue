<template>
  <div class="system-config">
    <p class="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
      {{ loading || saving || passkeysLoading || registeringPasskey ? t('common.loading') : '' }}
    </p>
    <div class="subpage-header-card">
      <div class="subpage-header">
        <div class="header-desc">
          <span class="desc-text">{{ t('config.subtitle') }}</span>
          <span class="desc-divider" aria-hidden="true">·</span>
          <div class="desc-meta">
            <el-tag size="small" type="info" effect="plain">{{ t('config.liveApply') }}</el-tag>
          </div>
        </div>
        <div class="header-actions">
          <ActionFeedbackButton
            type="primary"
            size="small"
            :icon="DocumentChecked"
            :loading="saving"
            :disabled="loading || !configLoaded || updatingAuthMode"
            :success="saveSucceeded"
            @click="saveConfig"
          >
            {{ t('config.save') }}
          </ActionFeedbackButton>
        </div>
      </div>
    </div>

    <el-card v-loading="loading" :aria-busy="loading || saving" shadow="never">

      <el-alert v-if="loadFailed" type="error" :closable="false" show-icon>
        <template #title>{{ t('config.loadFailed') }}</template>
        <el-button :loading="loading" @click="fetchConfig">{{ t('common.retry') }}</el-button>
      </el-alert>
      <el-tabs v-else-if="configLoaded" v-model="activeTab">
        <!-- 基础配置 -->
        <el-tab-pane :label="t('config.basic')" name="basic">
          <el-form :disabled="saving" :model="configForm.base" label-width="140px" class="config-form">
            <el-form-item :label="t('config.siteName')">
              <el-input v-model="configForm.base.name" />
            </el-form-item>

            <el-form-item :label="t('config.siteDescription')">
              <el-input v-model="configForm.base.description" type="textarea" :rows="3" />
            </el-form-item>
          </el-form>
        </el-tab-pane>

        <!-- 上传配置 -->
        <el-tab-pane :label="t('config.upload')" name="upload">
          <el-form :disabled="saving" :model="configForm" label-width="160px" class="config-form config-form--wide">
            <el-form-item :label="t('config.fileShare')">
              <el-switch v-model="configForm.transfer.enable_file_share" :active-value="1" :inactive-value="0" />
            </el-form-item>

            <el-form-item :label="t('config.textShare')">
              <el-switch v-model="configForm.transfer.enable_text_share" :active-value="1" :inactive-value="0" />
            </el-form-item>

            <el-form-item :label="t('config.openUpload')">
              <el-switch v-model="configForm.transfer.upload.openupload" :active-value="1" :inactive-value="0" />
            </el-form-item>

            <el-form-item :label="t('config.uploadSize')">
              <div class="config-number-field">
                <div class="config-number-control">
                  <el-input-number
                    v-describedby="'config-upload-size-hint'"
                    v-model="uploadSizeMb"
                    :min="1"
                    :max="95"
                    :step="1"
                    controls-position="right"
                  />
                  <span class="config-number-unit">MB</span>
                </div>
                <span id="config-upload-size-hint" class="field-hint">
                  {{ t('config.uploadSizeHint') }}
                </span>
              </div>
            </el-form-item>

            <el-form-item :label="t('config.totalStorage')">
              <div class="config-number-field">
                <div class="config-number-control">
                  <el-input-number
                    v-describedby="'config-total-storage-hint'"
                    v-model="totalStorageGiB"
                    :min="1"
                    :step="1"
                    controls-position="right"
                  />
                  <span class="config-number-unit">GiB</span>
                </div>
                <span id="config-total-storage-hint" class="field-hint">
                  {{ t('config.totalStorageHint') }}
                </span>
              </div>
            </el-form-item>

            <el-form-item :label="t('config.defaultExpire')">
              <div class="config-number-control">
                <el-input-number
                  v-model="configForm.transfer.expire_default"
                  :min="1"
                  :max="configForm.transfer.max_expire_hours"
                  controls-position="right"
                />
                <span class="config-number-unit">h</span>
              </div>
            </el-form-item>

            <el-form-item :label="t('config.maxExpire')">
              <div class="config-number-control">
                <el-input-number
                  v-model="configForm.transfer.max_expire_hours"
                  :min="1"
                  :max="8760"
                  controls-position="right"
                />
                <span class="config-number-unit">h</span>
              </div>
            </el-form-item>

            <el-form-item :label="t('config.maxDownloads')">
              <div class="config-number-control">
                <el-input-number
                  v-model="configForm.transfer.max_count"
                  :min="1"
                  :max="1000000"
                  controls-position="right"
                />
                <span class="config-number-unit" aria-hidden="true"></span>
              </div>
            </el-form-item>
          </el-form>
        </el-tab-pane>

        <!-- 安全与限流 -->
        <el-tab-pane :label="t('config.security')" name="security">
          <el-form :disabled="saving" :model="configForm.security" label-width="160px" class="config-form config-form--wide">
            <el-form-item :label="t('config.auditLog')">
              <el-switch v-model="configForm.security.enable_audit_log" :active-value="1" :inactive-value="0" />
            </el-form-item>

            <el-form-item :label="t('config.accessLog')">
              <el-switch
                v-describedby="'config-access-log-hint'"
                v-model="configForm.security.enable_access_log"
                :active-value="1"
                :inactive-value="0"
              />
              <span id="config-access-log-hint" class="field-hint">
                {{ t('config.accessLogHint') }}
              </span>
            </el-form-item>

            <el-form-item :label="t('config.nativeRateLimit')">
              <el-switch v-model="configForm.transfer.rate_limit.enabled" :active-value="1" :inactive-value="0" />
            </el-form-item>

            <el-form-item :label="t('config.uploadInitRate')">
              <el-input-number v-model="configForm.transfer.rate_limit.upload_per_minute" :min="1" :max="600" />
            </el-form-item>

            <el-form-item :label="t('config.uploadPartRate')">
              <el-input-number v-model="configForm.transfer.rate_limit.upload_part_per_minute" :min="1" :max="2000" />
            </el-form-item>

            <el-form-item :label="t('config.resolveRate')">
              <el-input-number v-model="configForm.transfer.rate_limit.resolve_per_minute" :min="1" :max="2000" />
            </el-form-item>

            <el-form-item :label="t('config.downloadRate')">
              <el-input-number v-model="configForm.transfer.rate_limit.download_per_minute" :min="1" :max="2000" />
            </el-form-item>

            <el-form-item :label="t('config.authRate')">
              <el-input-number v-model="configForm.transfer.rate_limit.auth_per_15_min" :min="1" :max="300" />
            </el-form-item>

            <el-form-item :label="t('config.turnstile')">
              <el-switch v-model="configForm.security.require_turnstile" :active-value="1" :inactive-value="0" />
            </el-form-item>

            <el-form-item :label="t('config.turnstileSiteKey')">
              <el-input v-model="configForm.security.turnstile_site_key" />
            </el-form-item>
          </el-form>
        </el-tab-pane>

        <!-- 通行密钥 (Passkeys) -->
        <el-tab-pane :label="t('config.passkeyTab')" name="passkey">
          <div class="passkey-panel" :aria-busy="passkeysLoading || registeringPasskey">
            <div class="passkey-overview">
              <div class="passkey-overview-text">
                <p class="passkey-intro">{{ t('passkey.intro') }}</p>
              </div>
              <el-tag size="small" type="info" effect="plain" class="passkey-count-tag">
                {{ t('passkey.countSummary', { count: passkeys.length, max: maxPasskeys }) }}
              </el-tag>
            </div>

            <el-alert
              v-if="!passkeySupported"
              type="warning"
              :closable="false"
              show-icon
              class="passkey-warning-alert"
            >
              <template #title>
                {{ invalidPasskeyDomain ? t('passkey.domainHint') : t('passkey.unsupportedBrowser') }}
              </template>
            </el-alert>

            <form class="passkey-add-bar" @submit.prevent="handleRegisterPasskey">
              <label class="sr-only" for="new-passkey-label">{{ t('passkey.labelPlaceholder') }}</label>
              <el-input
                id="new-passkey-label"
                v-model="newPasskeyLabel"
                :placeholder="t('passkey.labelPlaceholder')"
                :maxlength="64"
                :disabled="!passkeySupported || registeringPasskey || passkeys.length >= maxPasskeys"
                clearable
                class="passkey-label-input"
              />
              <el-button
                type="primary"
                native-type="submit"
                :icon="Key"
                :loading="registeringPasskey"
                :disabled="!passkeySupported || passkeysLoading || passkeys.length >= maxPasskeys"
              >
                {{ registeringPasskey ? t('passkey.adding') : t('passkey.addButton') }}
              </el-button>
            </form>

            <div class="passkey-policy-card">
              <div class="passkey-policy-header">
                <span class="passkey-policy-title">{{ t('passkey.policyTitle') }}</span>
                <p v-if="currentRpPasskeyCount === 0" class="passkey-policy-desc">
                  {{ t('passkey.policyNeedKeyOnDomain') }}
                </p>
              </div>
              <el-radio-group
                :model-value="authMode"
                class="passkey-mode-group"
                :disabled="saving || updatingAuthMode || passkeysLoading"
                @change="handleAuthModeChange"
              >
                <el-radio value="either" class="passkey-mode-option">
                  <span class="passkey-mode-label">{{ t('passkey.mode.either') }}</span>
                  <span class="passkey-mode-desc">{{ t('passkey.mode.eitherDesc') }}</span>
                </el-radio>
                <el-radio
                  value="two_factor"
                  class="passkey-mode-option"
                  :disabled="currentRpPasskeyCount === 0 && authMode !== 'two_factor'"
                >
                  <span class="passkey-mode-label">{{ t('passkey.mode.twoFactor') }}</span>
                  <span class="passkey-mode-desc">{{ t('passkey.mode.twoFactorDesc') }}</span>
                </el-radio>
                <el-radio
                  value="passwordless"
                  class="passkey-mode-option"
                  :disabled="currentRpPasskeyCount === 0 && authMode !== 'passwordless'"
                >
                  <span class="passkey-mode-label">{{ t('passkey.mode.passwordless') }}</span>
                  <span class="passkey-mode-desc">{{ t('passkey.mode.passwordlessDesc') }}</span>
                </el-radio>
              </el-radio-group>
            </div>

            <el-alert
              v-if="passkeysLoadFailed"
              type="error"
              :closable="false"
              show-icon
              class="passkey-error-alert"
            >
              <template #title>{{ t('passkey.loadFailed') }}</template>
              <el-button size="small" :loading="passkeysLoading" @click="fetchPasskeys">
                {{ t('common.retry') }}
              </el-button>
            </el-alert>

            <div v-else-if="!passkeysLoading && passkeys.length === 0" class="passkey-empty">
              <el-icon class="passkey-empty-icon" aria-hidden="true"><Key /></el-icon>
              <p>{{ t('passkey.empty') }}</p>
            </div>

            <ul v-else class="passkey-list">
              <li v-for="item in passkeys" :key="item.id" class="passkey-item">
                <div class="passkey-item-main">
                  <div class="passkey-item-icon" aria-hidden="true">
                    <el-icon><Key /></el-icon>
                  </div>
                  <div class="passkey-item-body">
                    <div v-if="editingPasskeyId === item.id" class="passkey-rename-row">
                      <el-input
                        v-model="editingPasskeyLabel"
                        size="small"
                        :maxlength="64"
                        :disabled="renamingPasskey"
                        class="passkey-rename-input"
                        @keydown.enter.prevent="submitRenamePasskey(item.id)"
                        @keydown.esc.prevent="cancelRenamePasskey"
                      />
                      <el-button
                        type="primary"
                        size="small"
                        :icon="Check"
                        :loading="renamingPasskey"
                        @click="submitRenamePasskey(item.id)"
                      >
                        {{ t('passkey.renameSave') }}
                      </el-button>
                      <el-button
                        size="small"
                        :icon="Close"
                        :disabled="renamingPasskey"
                        @click="cancelRenamePasskey"
                      >
                        {{ t('common.cancel') }}
                      </el-button>
                    </div>
                    <div v-else class="passkey-title-row">
                      <span class="passkey-name">{{ item.label }}</span>
                      <el-tag
                        size="small"
                        :type="item.device_type === 'multiDevice' ? 'success' : 'info'"
                        effect="plain"
                      >
                        {{ item.device_type === 'multiDevice' ? t('passkey.multiDevice') : t('passkey.singleDevice') }}
                      </el-tag>
                      <el-tag size="small" type="info" effect="plain" class="code-font">
                        {{ formatPasskeyAlgorithm(item.algorithm) }}
                      </el-tag>
                      <el-tag
                        size="small"
                        :type="item.current_rp ? 'info' : 'warning'"
                        effect="plain"
                        class="code-font"
                      >
                        {{ item.current_rp ? item.rp_id : t('passkey.otherDomainTag', { domain: item.rp_id }) }}
                      </el-tag>
                    </div>

                    <div class="passkey-meta-row">
                      <span>{{ t('passkey.createdAt', { time: formatDateTime(item.created_at) }) }}</span>
                      <span class="meta-dot" aria-hidden="true">·</span>
                      <span>
                        {{ item.last_used_at ? t('passkey.lastUsedAt', { time: formatDateTime(item.last_used_at) }) : t('passkey.neverUsed') }}
                      </span>
                    </div>

                    <p
                      v-if="isProtectedPasskey(item)"
                      class="passkey-protected-hint"
                    >
                      {{ t('passkey.lastKeyProtectedHint') }}
                    </p>
                  </div>
                </div>

                <div v-if="editingPasskeyId !== item.id" class="passkey-item-actions">
                  <el-button
                    size="small"
                    :icon="Edit"
                    :disabled="deletingPasskeyId === item.id"
                    @click="startRenamePasskey(item)"
                  >
                    {{ t('passkey.rename') }}
                  </el-button>
                  <el-button
                    type="danger"
                    plain
                    size="small"
                    :icon="Delete"
                    :loading="deletingPasskeyId === item.id"
                    :disabled="isProtectedPasskey(item)"
                    @click="confirmDeletePasskey(item)"
                  >
                    {{ t('common.delete') }}
                  </el-button>
                </div>
              </li>
            </ul>
          </div>
        </el-tab-pane>
      </el-tabs>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, reactive, onMounted, watch } from 'vue'
import type { Directive } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Check, Close, Delete, DocumentChecked, Edit, Key } from '@element-plus/icons-vue'
import { adminApi, type AdminAuthMode, type AdminConfig, type AdminPasskeyItem } from '@/api/admin'
import ActionFeedbackButton from '@/components/ActionFeedbackButton.vue'
import { useActionFeedback } from '@/composables/useActionFeedback'
import { useConfigStore } from '@/stores/config'
import { useI18n } from '@/i18n'
import { formatDateTime } from '@/utils/format'
import {
  createPasskeyCredential,
  formatPasskeyAlgorithm,
  isInvalidPasskeyDomain,
  isPasskeyAlreadyRegisteredError,
  isPasskeySupported,
  isPasskeyUserCancelled,
  resolvePasskeyBrowserErrorKey,
  suggestDefaultPasskeyLabel,
} from '@/utils/passkey'

const loading = ref(false)
const configLoaded = ref(false)
const loadFailed = ref(false)
const saving = ref(false)
const activeTab = ref('basic')
const configStore = useConfigStore()
const { t } = useI18n()
const { active: saveSucceeded, reset: resetSaveFeedback, show: showSaveSucceeded } = useActionFeedback()
const BYTES_PER_MB = 1024 * 1024
const BYTES_PER_GIB = 1024 * 1024 * 1024

const passkeySupported = isPasskeySupported()
const invalidPasskeyDomain = isInvalidPasskeyDomain()
const passkeys = ref<AdminPasskeyItem[]>([])
const maxPasskeys = ref(20)
const authMode = ref<AdminAuthMode>('either')
const passkeysLoading = ref(false)
const passkeysLoadFailed = ref(false)
const registeringPasskey = ref(false)
const newPasskeyLabel = ref('')
const updatingAuthMode = ref(false)
const editingPasskeyId = ref<string | null>(null)
const editingPasskeyLabel = ref('')
const renamingPasskey = ref(false)
const deletingPasskeyId = ref<string | null>(null)

const currentRpPasskeyCount = computed(
  () => passkeys.value.filter((item) => item.current_rp).length,
)

const isProtectedPasskey = (item: AdminPasskeyItem): boolean => (
  authMode.value !== 'either' && item.current_rp && currentRpPasskeyCount.value <= 1
)

const connectDescription = (root: HTMLElement, descriptionId: string) => {
  const control = root.matches('input, textarea, select, [role="switch"], [role="spinbutton"]')
    ? root
    : root.querySelector<HTMLElement>('input, textarea, select, [role="switch"], [role="spinbutton"]')
  if (!control) return

  const descriptionIds = new Set(
    (control.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean)
  )
  descriptionIds.add(descriptionId)
  control.setAttribute('aria-describedby', Array.from(descriptionIds).join(' '))
}

const vDescribedby: Directive<HTMLElement, string> = {
  mounted(root, binding) {
    connectDescription(root, binding.value)
  },
  updated(root, binding) {
    connectDescription(root, binding.value)
  }
}

const configForm = reactive({
  base: {
    name: '',
    description: ''
  },
  storage: {
    type: 'r2',
    max_size: 50,
    max_total_storage_bytes: 8 * BYTES_PER_GIB
  },
  transfer: {
    max_count: 10,
    expire_default: 24,
    max_expire_hours: 168,
    enable_text_share: 1,
    enable_file_share: 1,
    upload: {
      openupload: 1,
      uploadsize: 50 * BYTES_PER_MB
    },
    rate_limit: {
      enabled: 1,
      upload_per_minute: 10,
      upload_part_per_minute: 80,
      resolve_per_minute: 120,
      download_per_minute: 120,
      auth_per_15_min: 20
    }
  },
  security: {
    enable_audit_log: 1,
    enable_access_log: 0,
    require_turnstile: 0,
    turnstile_site_key: ''
  }
})

const uploadSizeMb = computed({
  get: () => Math.round((configForm.transfer.upload.uploadsize / BYTES_PER_MB) * 100) / 100,
  set: (value: number | undefined) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return
    configForm.transfer.upload.uploadsize = Math.round(value * BYTES_PER_MB)
  }
})

const totalStorageGiB = computed({
  get: () => Math.round((configForm.storage.max_total_storage_bytes / BYTES_PER_GIB) * 100) / 100,
  set: (value: number | undefined) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return
    configForm.storage.max_total_storage_bytes = Math.round(value * BYTES_PER_GIB)
  }
})

watch(
  () => configForm.transfer.max_expire_hours,
  (maxHours) => {
    if (typeof maxHours === 'number' && configForm.transfer.expire_default > maxHours) {
      configForm.transfer.expire_default = maxHours
    }
  },
)

const applyConfig = (config: AdminConfig) => {
  Object.assign(configForm.base, config.base)
  Object.assign(configForm.storage, config.storage)
  Object.assign(configForm.transfer, config.transfer)
  configForm.security.enable_audit_log = config.security.enable_audit_log
  configForm.security.enable_access_log = config.security.enable_access_log
  configForm.security.require_turnstile = config.security.require_turnstile
  configForm.security.turnstile_site_key = config.security.turnstile_site_key
}

const fetchConfig = async () => {
  if (loading.value) return
  loading.value = true
  configLoaded.value = false
  loadFailed.value = false
  try {
    const res = await adminApi.getConfig()
    if (res.code !== 200 || !res.data) throw new Error(res.message)
    applyConfig(res.data)
    configLoaded.value = true
  } catch (error) {
    loadFailed.value = true
    console.error('Failed to load config:', error)
  } finally {
    loading.value = false
  }
}

const fetchPasskeys = async () => {
  if (passkeysLoading.value) return
  passkeysLoading.value = true
  passkeysLoadFailed.value = false
  try {
    const res = await adminApi.getPasskeys()
    if (res.code !== 200 || !res.data) throw new Error(res.message)
    passkeys.value = res.data.items
    maxPasskeys.value = res.data.max_passkeys || 20
    authMode.value = res.data.auth_mode || 'either'
  } catch (error) {
    passkeysLoadFailed.value = true
    console.error('Failed to load passkeys:', error)
  } finally {
    passkeysLoading.value = false
  }
}

const handleRegisterPasskey = async () => {
  if (!passkeySupported || registeringPasskey.value || passkeys.value.length >= maxPasskeys.value) {
    return
  }
  const chosenLabel = newPasskeyLabel.value.trim() || suggestDefaultPasskeyLabel()
  registeringPasskey.value = true
  try {
    const optionsRes = await adminApi.getPasskeyRegisterOptions()
    if (optionsRes.code !== 200 || !optionsRes.data) return
    const credential = await createPasskeyCredential(optionsRes.data.public_key)
    const verifyRes = await adminApi.verifyPasskeyRegister({
      challenge_id: optionsRes.data.challenge_id,
      label: chosenLabel,
      credential,
    })
    if (verifyRes.code === 200 && verifyRes.data) {
      passkeys.value = [verifyRes.data.passkey, ...passkeys.value]
      newPasskeyLabel.value = ''
      ElMessage.success(t('passkey.addDone'))
    }
  } catch (error: unknown) {
    if (isPasskeyUserCancelled(error)) {
      ElMessage.info(t('passkey.cancelled'))
      return
    }
    if (isPasskeyAlreadyRegisteredError(error)) {
      ElMessage.warning(t('passkey.alreadyOnDevice'))
      return
    }
    const browserKey = resolvePasskeyBrowserErrorKey(error)
    if (browserKey) {
      ElMessage.error(t(browserKey))
    }
    console.error('Failed to register passkey:', error)
  } finally {
    registeringPasskey.value = false
  }
}

const handleAuthModeChange = async (value: string | number | boolean | undefined) => {
  if (value !== 'either' && value !== 'two_factor' && value !== 'passwordless') return
  const nextMode: AdminAuthMode = value
  const previousMode = authMode.value
  if (nextMode === previousMode || updatingAuthMode.value) return

  authMode.value = nextMode
  updatingAuthMode.value = true
  try {
    const res = await adminApi.updateConfig({
      security: { auth_mode: nextMode },
    })
    if (res.code === 200 && res.data?.security.auth_mode) {
      authMode.value = res.data.security.auth_mode
      ElMessage.success(t('config.saveDone'))
    } else {
      authMode.value = previousMode
    }
  } catch {
    authMode.value = previousMode
  } finally {
    updatingAuthMode.value = false
  }
}

const startRenamePasskey = (item: AdminPasskeyItem) => {
  editingPasskeyId.value = item.id
  editingPasskeyLabel.value = item.label
}

const cancelRenamePasskey = () => {
  editingPasskeyId.value = null
  editingPasskeyLabel.value = ''
}

const submitRenamePasskey = async (id: string) => {
  if (renamingPasskey.value) return
  const trimmed = editingPasskeyLabel.value.trim()
  if (!trimmed) {
    ElMessage.warning(t('passkey.renameRequired'))
    return
  }
  renamingPasskey.value = true
  try {
    const res = await adminApi.renamePasskey(id, trimmed)
    if (res.code === 200 && res.data) {
      passkeys.value = passkeys.value.map((item) => (
        item.id === id ? res.data.passkey : item
      ))
      cancelRenamePasskey()
      ElMessage.success(t('passkey.renameDone'))
    }
  } catch (error) {
    console.error('Failed to rename passkey:', error)
  } finally {
    renamingPasskey.value = false
  }
}

const confirmDeletePasskey = async (item: AdminPasskeyItem) => {
  if (isProtectedPasskey(item) || deletingPasskeyId.value) return
  try {
    await ElMessageBox.confirm(
      t('passkey.deleteConfirm', { name: item.label }),
      t('passkey.deleteTitle'),
      {
        type: 'warning',
        confirmButtonText: t('common.delete'),
        cancelButtonText: t('common.cancel'),
      },
    )
    deletingPasskeyId.value = item.id
    const res = await adminApi.deletePasskey(item.id)
    if (res.code === 200) {
      passkeys.value = passkeys.value.filter((candidate) => candidate.id !== item.id)
      if (editingPasskeyId.value === item.id) cancelRenamePasskey()
      if (passkeys.value.length === 0) {
        authMode.value = 'either'
      }
      ElMessage.success(t('passkey.deleteDone'))
    }
  } catch (error: unknown) {
    if (error !== 'cancel' && error !== 'close') {
      console.error('Failed to delete passkey:', error)
    }
  } finally {
    deletingPasskeyId.value = null
  }
}

const saveConfig = async () => {
  if (!configLoaded.value || loading.value || saving.value || updatingAuthMode.value) return
  saving.value = true
  resetSaveFeedback()
  try {
    // Passkey sign-in mode is persisted independently on the Passkeys tab so
    // saving general settings from another tab never overwrites it.
    const payload = {
      base: configForm.base,
      storage: configForm.storage,
      transfer: configForm.transfer,
      security: {
        enable_audit_log: configForm.security.enable_audit_log,
        enable_access_log: configForm.security.enable_access_log,
        require_turnstile: configForm.security.require_turnstile,
        turnstile_site_key: configForm.security.turnstile_site_key,
      },
    }
    const res = await adminApi.updateConfig(payload)
    if (res.code === 200) {
      applyConfig(res.data)
      await configStore.refreshConfig()
      showSaveSucceeded()
      ElMessage.success(t('config.saveDone'))
    } else {
      ElMessage.error(res.message || t('config.saveFailed'))
    }
  } catch (error) {
    console.error('Failed to save config:', error)
  } finally {
    saving.value = false
  }
}

onMounted(() => {
  void fetchConfig()
  void fetchPasskeys()
})
</script>

<style scoped>
.system-config {
  padding: 0;
}

.config-form {
  max-width: 620px;
  padding-top: var(--space-xs);
}

.config-form--wide {
  max-width: 740px;
}

.field-hint {
  margin-left: var(--space-xs);
  color: var(--text-secondary);
  font-size: var(--fs-caption-up);
}

.config-number-field {
  display: flex;
  width: 100%;
  min-width: 0;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-2xs);
}

.config-number-control {
  display: grid;
  width: min(100%, 232px);
  min-width: 0;
  grid-template-columns: minmax(0, 190px) 32px;
  column-gap: var(--space-xs);
  align-items: center;
}

.config-number-control :deep(.el-input-number) {
  width: 100%;
  height: 38px;
}

.config-number-control :deep(.el-input__wrapper) {
  min-height: 38px;
}

.config-number-unit {
  display: block;
  width: 32px;
  color: var(--text-secondary);
  font-size: var(--fs-body-sm);
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
}

.config-number-field .field-hint {
  margin-left: 0;
  line-height: 1.5;
}

/* ---- Passkey management tab -------------------------------------------- */
.passkey-panel {
  display: flex;
  max-width: 760px;
  flex-direction: column;
  gap: var(--space-sm);
  padding-top: var(--space-2xs);
}

.passkey-overview {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-xs);
}

.passkey-overview-text {
  min-width: 0;
  flex: 1 1 320px;
}

.passkey-intro {
  margin: 0;
  color: var(--text-regular);
  font-size: var(--fs-body-sm);
  line-height: var(--leading-body);
}

.passkey-count-tag {
  flex-shrink: 0;
}

.passkey-warning-alert,
.passkey-error-alert {
  margin: 0;
}

.passkey-add-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-xs);
}

.passkey-label-input {
  flex: 1 1 260px;
}

.passkey-policy-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
  padding: var(--space-sm);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  background: var(--surface-page);
}

.passkey-policy-header {
  min-width: 0;
}

.passkey-policy-title {
  display: block;
  margin-bottom: var(--space-3xs);
  color: var(--text-primary);
  font-size: var(--fs-body-sm);
  font-weight: 600;
}

.passkey-policy-desc {
  margin: 0;
  color: var(--text-secondary);
  font-size: var(--fs-caption);
  line-height: 1.5;
}

.passkey-mode-group {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: var(--space-2xs);
}

.passkey-mode-option {
  display: flex;
  height: auto !important;
  margin-right: 0 !important;
  padding: var(--space-2xs) var(--space-xs);
  align-items: flex-start;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  white-space: normal;
}

.passkey-mode-option :deep(.el-radio__input) {
  margin-top: 3px;
}

.passkey-mode-option :deep(.el-radio__label) {
  display: flex;
  flex-direction: column;
  gap: 2px;
  line-height: 1.45;
  white-space: normal;
}

.passkey-mode-label {
  color: var(--text-primary);
  font-size: var(--fs-body-sm);
  font-weight: 500;
}

.passkey-mode-desc {
  color: var(--text-secondary);
  font-size: var(--fs-caption);
}

.passkey-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2xs);
  padding: var(--space-lg) var(--space-sm);
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius-lg);
  background: var(--surface-page);
  color: var(--text-secondary);
  text-align: center;
}

.passkey-empty p {
  margin: 0;
  max-width: 480px;
  font-size: var(--fs-body-sm);
  line-height: var(--leading-body);
}

.passkey-empty-icon {
  font-size: var(--fs-display-sm);
  color: var(--primary-ink);
}

.passkey-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
  margin: 0;
  padding: 0;
  list-style: none;
}

.passkey-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-xs) var(--space-sm);
  padding: var(--space-sm);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  background: var(--surface-page);
}

.passkey-item-main {
  display: flex;
  min-width: 0;
  flex: 1 1 320px;
  align-items: flex-start;
  gap: var(--space-xs);
}

.passkey-item-icon {
  display: inline-flex;
  width: 36px;
  height: 36px;
  flex: 0 0 36px;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-md);
  background: var(--primary-soft);
  color: var(--primary-ink);
  font-size: var(--fs-title-md);
}

.passkey-item-body {
  min-width: 0;
  flex: 1;
}

.passkey-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2xs);
  margin-bottom: var(--space-3xs);
}

.passkey-name {
  color: var(--text-primary);
  font-size: var(--fs-body-sm);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.code-font {
  font-family: var(--font-code);
}

.passkey-meta-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-3xs) var(--space-2xs);
  color: var(--text-secondary);
  font-size: var(--fs-caption);
  line-height: 1.45;
}

.meta-dot {
  color: var(--text-secondary);
}

.passkey-protected-hint {
  margin: var(--space-3xs) 0 0;
  color: var(--warning-ink);
  font-size: var(--fs-caption-up);
}

.passkey-rename-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2xs);
  margin-bottom: var(--space-3xs);
}

.passkey-rename-input {
  max-width: 240px;
}

.passkey-item-actions {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: var(--space-2xs);
}

@media (max-width: 767px) {
  .config-form :deep(.el-form-item) {
    display: block;
  }

  .config-form :deep(.el-form-item__label) {
    width: auto !important;
    height: auto;
    margin-bottom: var(--space-2xs);
    line-height: 1.4;
  }

  .config-form :deep(.el-form-item__content) {
    margin-left: 0 !important;
  }

  .field-hint {
    display: block;
    width: 100%;
    margin: var(--space-2xs) 0 0;
  }

  .config-number-field {
    width: 100%;
  }

  .config-number-field .field-hint {
    margin-top: 0;
  }

  .config-number-control {
    width: 100%;
    grid-template-columns: minmax(0, 1fr) 32px;
  }

  .passkey-add-bar {
    align-items: stretch;
    flex-direction: column;
  }

  .passkey-label-input {
    flex: 0 1 auto;
  }

  .passkey-policy-card {
    align-items: flex-start;
  }

  .passkey-item {
    align-items: stretch;
    flex-direction: column;
  }

  .passkey-item-main {
    flex: 0 1 auto;
  }

  .passkey-item-actions {
    justify-content: flex-end;
  }
}
</style>

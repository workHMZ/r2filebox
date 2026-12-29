<template>
  <main
    id="main-content"
    class="login-container"
    tabindex="-1"
    aria-labelledby="admin-login-title"
  >
    <div class="login-toolbar">
      <InterfaceControls />
    </div>

    <div class="login-card" :aria-busy="authMethodsLoading || loading || passkeyLoading">
      <div class="login-header">
        <AppLogo size="large" />
        <h1 id="admin-login-title">{{ configStore.siteName }}</h1>
        <p>{{ t('admin.login.subtitle') }}</p>
      </div>

      <div v-if="authMethodsLoading" class="login-methods-loading" role="status">
        {{ t('common.loading') }}
      </div>

      <!-- 二次验证第二步：密码已通过，等待通行密钥断言 -->
      <div v-else-if="pendingMfa" class="passkey-login-section">
        <p class="passkey-only-banner" role="status">
          {{ t('admin.login.mfaStepNotice') }}
        </p>

        <el-button
          type="primary"
          size="large"
          class="login-button passkey-login-button"
          :icon="Key"
          :loading="passkeyLoading"
          :disabled="!passkeySupported"
          :aria-busy="passkeyLoading"
          @click="handleMfaPasskeyVerify"
        >
          {{ passkeyLoading ? t('admin.login.passkeyLoading') : t('admin.login.mfaVerifyButton') }}
        </el-button>

        <p v-if="!passkeySupported" class="passkey-browser-warning" role="alert">
          {{ invalidPasskeyDomain ? t('passkey.domainHint') : t('passkey.unsupportedBrowser') }}
        </p>

        <el-button
          size="default"
          class="mfa-reset-button"
          :disabled="passkeyLoading"
          @click="resetMfaStep"
        >
          {{ t('admin.login.mfaBackToPassword') }}
        </el-button>
      </div>

      <template v-else>
        <div v-if="authMethods.passkey_enabled" class="passkey-login-section">
          <p v-if="!authMethods.password_enabled" class="passkey-only-banner" role="status">
            {{ t('admin.login.passkeyOnlyHint') }}
          </p>

          <el-button
            type="primary"
            size="large"
            class="login-button passkey-login-button"
            :icon="Key"
            :loading="passkeyLoading"
            :disabled="loading || !passkeySupported"
            :aria-busy="passkeyLoading"
            @click="handlePasskeyLogin"
          >
            {{ passkeyLoading ? t('admin.login.passkeyLoading') : t('admin.login.passkeyButton') }}
          </el-button>

          <p v-if="!passkeySupported" class="passkey-browser-warning" role="alert">
            {{ invalidPasskeyDomain ? t('passkey.domainHint') : t('passkey.unsupportedBrowser') }}
          </p>

          <div v-if="authMethods.password_enabled" class="login-method-divider" aria-hidden="true">
            <span>{{ t('admin.login.orPassword') }}</span>
          </div>
        </div>

        <el-form
          v-if="authMethods.password_enabled"
          ref="loginFormRef"
          :model="loginForm"
          :rules="loginRules"
          :validate-on-rule-change="false"
          :aria-busy="loading"
          class="login-form"
          @submit.prevent="handleLogin"
        >
          <p v-if="authMethods.mfa_required" class="passkey-only-banner mfa-hint-banner" role="status">
            {{ t('admin.login.mfaHint') }}
          </p>

          <el-form-item ref="usernameFormItemRef" prop="username" class="form-item-glass">
            <label class="sr-only" for="admin-login-username">{{ t('admin.login.username') }}</label>
            <el-input
              id="admin-login-username"
              ref="usernameInputRef"
              v-model="loginForm.username"
              name="username"
              :placeholder="t('admin.login.username')"
              size="large"
              autocomplete="username"
              :disabled="passkeyLoading"
              :aria-invalid="usernameInvalid"
              :aria-describedby="usernameInvalid ? 'admin-login-username-error' : undefined"
              clearable
              @input="loginError = ''"
            >
              <template #prefix>
                <el-icon aria-hidden="true"><User /></el-icon>
              </template>
            </el-input>
            <template #error="{ error }">
              <div id="admin-login-username-error" class="el-form-item__error" role="alert">{{ error }}</div>
            </template>
          </el-form-item>

          <el-form-item ref="passwordFormItemRef" prop="password" class="form-item-glass">
            <label class="sr-only" for="admin-login-password">{{ t('admin.login.password') }}</label>
            <el-input
              id="admin-login-password"
              ref="passwordInputRef"
              v-model="loginForm.password"
              name="password"
              :type="passwordVisible ? 'text' : 'password'"
              :placeholder="t('admin.login.password')"
              size="large"
              autocomplete="current-password"
              :disabled="passkeyLoading"
              :aria-invalid="passwordInvalid"
              :aria-describedby="passwordInvalid ? 'admin-login-password-error' : undefined"
              @input="loginError = ''"
            >
              <template #prefix>
                <el-icon aria-hidden="true"><Lock /></el-icon>
              </template>
              <template #suffix>
                <button
                  type="button"
                  class="password-toggle"
                  :aria-label="passwordVisible ? t('a11y.hidePassword') : t('a11y.showPassword')"
                  :aria-pressed="passwordVisible"
                  :title="passwordVisible ? t('a11y.hidePassword') : t('a11y.showPassword')"
                  @click="passwordVisible = !passwordVisible"
                >
                  <el-icon aria-hidden="true">
                    <View v-if="passwordVisible" />
                    <Hide v-else />
                  </el-icon>
                </button>
              </template>
            </el-input>
            <template #error="{ error }">
              <div id="admin-login-password-error" class="el-form-item__error" role="alert">{{ error }}</div>
            </template>
          </el-form-item>

          <el-form-item class="actions-row">
            <el-button
              :type="authMethods.passkey_enabled ? 'default' : 'primary'"
              size="large"
              native-type="submit"
              class="login-button"
              :icon="Promotion"
              :loading="loading"
              :disabled="passkeyLoading"
              :aria-busy="loading"
            >
              {{ loading ? t('admin.login.loading') : t('admin.login.button') }}
            </el-button>
          </el-form-item>
        </el-form>
      </template>

      <p v-if="loginError" class="sr-only" role="alert">{{ loginError }}</p>

      <div class="login-footer">
        <el-button link class="back-home-btn" :icon="Back" @click="$router.push('/')">
          {{ t('common.home') }}
        </el-button>
      </div>
    </div>
  </main>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, reactive, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import type { FormInstance, FormItemInstance, InputInstance } from 'element-plus'
import { User, Lock, Promotion, Back, View, Hide, Key } from '@element-plus/icons-vue'
import { adminApi, type AdminAuthMode } from '@/api/admin'
import { useUserStore } from '@/stores/user'
import { useConfigStore } from '@/stores/config'
import { useI18n } from '@/i18n'
import AppLogo from '@/components/AppLogo.vue'
import InterfaceControls from '@/components/InterfaceControls.vue'
import { safeAdminRedirect } from '@/utils/admin-redirect'
import {
  getPasskeyAssertion,
  isInvalidPasskeyDomain,
  isPasskeySupported,
  isPasskeyUserCancelled,
  resolvePasskeyBrowserErrorKey,
  type PasskeyRequestOptionsJSON,
} from '@/utils/passkey'

const router = useRouter()
const userStore = useUserStore()
const configStore = useConfigStore()
const { locale, t } = useI18n()
const loginFormRef = ref<FormInstance>()
const usernameFormItemRef = ref<FormItemInstance>()
const passwordFormItemRef = ref<FormItemInstance>()
const usernameInputRef = ref<InputInstance>()
const passwordInputRef = ref<InputInstance>()
const authMethodsLoading = ref(true)
const loading = ref(false)
const passkeyLoading = ref(false)
const passwordVisible = ref(false)
const loginError = ref('')
const passkeySupported = isPasskeySupported()
const invalidPasskeyDomain = isInvalidPasskeyDomain()

const pendingMfa = ref<{
  challengeId: string
  publicKey: PasskeyRequestOptionsJSON
} | null>(null)

const authMethods = reactive<{
  auth_mode: AdminAuthMode
  password_enabled: boolean
  passkey_enabled: boolean
  mfa_required: boolean
}>({
  auth_mode: 'either',
  password_enabled: true,
  passkey_enabled: false,
  mfa_required: false,
})

watch(locale, () => {
  loginFormRef.value?.clearValidate()
  loginError.value = ''
})

const loginForm = reactive({
  username: '',
  password: '',
})

const loginRules = computed(() => ({
  username: [
    { required: true, message: t('admin.login.requiredUser'), trigger: 'blur' },
  ],
  password: [
    { required: true, message: t('admin.login.requiredPassword'), trigger: 'blur' },
    { min: 6, message: t('admin.login.passwordLength'), trigger: 'blur' },
  ],
}))

const usernameInvalid = computed(() => usernameFormItemRef.value?.validateState === 'error')
const passwordInvalid = computed(() => passwordFormItemRef.value?.validateState === 'error')

const loadAuthMethods = async () => {
  try {
    const res = await adminApi.getAuthMethods()
    if (res.code === 200 && res.data) {
      authMethods.auth_mode = res.data.auth_mode
      authMethods.password_enabled = res.data.password_enabled
      authMethods.passkey_enabled = res.data.passkey_enabled
      authMethods.mfa_required = res.data.mfa_required
    }
  } catch {
    // Keep password login visible if method discovery cannot reach the Worker.
  } finally {
    authMethodsLoading.value = false
  }
}

const formatPasskeyFailure = (error: unknown): string => {
  const browserKey = resolvePasskeyBrowserErrorKey(error)
  if (browserKey) return t(browserKey)
  return error instanceof Error ? error.message : t('admin.login.failed')
}

const handlePasskeyLogin = async () => {
  if (loading.value || passkeyLoading.value || !passkeySupported) return
  loginError.value = ''
  passkeyLoading.value = true

  try {
    const optionsRes = await adminApi.getPasskeyLoginOptions()
    if (optionsRes.code !== 200 || !optionsRes.data) {
      throw new Error(optionsRes.message || t('admin.login.failed'))
    }
    const assertion = await getPasskeyAssertion(optionsRes.data.public_key)
    await userStore.loginWithPasskey(optionsRes.data.challenge_id, assertion)
    ElMessage.success(t('admin.login.done'))
    await router.replace(safeAdminRedirect(router.currentRoute.value.query.redirect))
  } catch (error: unknown) {
    if (isPasskeyUserCancelled(error)) {
      ElMessage.info(t('passkey.cancelled'))
      return
    }
    loginError.value = formatPasskeyFailure(error)
    ElMessage.error(loginError.value)
    await loadAuthMethods()
  } finally {
    passkeyLoading.value = false
  }
}

const handleMfaPasskeyVerify = async () => {
  if (!pendingMfa.value || passkeyLoading.value || !passkeySupported) return
  loginError.value = ''
  passkeyLoading.value = true
  const currentChallenge = pendingMfa.value

  let sentToServer = false
  try {
    const assertion = await getPasskeyAssertion(currentChallenge.publicKey)
    sentToServer = true
    await userStore.verifyMfaWithPasskey(currentChallenge.challengeId, assertion)
    pendingMfa.value = null
    ElMessage.success(t('admin.login.done'))
    await router.replace(safeAdminRedirect(router.currentRoute.value.query.redirect))
  } catch (error: unknown) {
    if (isPasskeyUserCancelled(error)) {
      ElMessage.info(t('passkey.cancelled'))
      return
    }
    // Once `/admin/passkey/mfa/verify` was called, the single-use challenge has
    // been consumed, so return to the password step for a fresh challenge.
    if (sentToServer) {
      pendingMfa.value = null
      loginForm.password = ''
    }
    loginError.value = formatPasskeyFailure(error)
    ElMessage.error(loginError.value)
  } finally {
    passkeyLoading.value = false
  }
}

const resetMfaStep = () => {
  pendingMfa.value = null
  loginForm.password = ''
  loginError.value = ''
}

const handleLogin = async () => {
  if (!loginFormRef.value || passkeyLoading.value) return

  loginError.value = ''
  const valid = await loginFormRef.value.validate().catch(() => false)
  if (!valid) {
    await nextTick()
    if (usernameInvalid.value) {
      usernameInputRef.value?.focus()
    } else if (passwordInvalid.value) {
      passwordInputRef.value?.focus()
    }
    return
  }

  loading.value = true
  try {
    const outcome = await userStore.login(loginForm.username, loginForm.password)
    if (outcome.mfaRequired) {
      pendingMfa.value = {
        challengeId: outcome.challengeId,
        publicKey: outcome.publicKey,
      }
      loading.value = false
      if (passkeySupported) {
        await handleMfaPasskeyVerify()
      }
      return
    }
    ElMessage.success(t('admin.login.done'))
    await router.replace(safeAdminRedirect(router.currentRoute.value.query.redirect))
  } catch (error: unknown) {
    loginError.value = error instanceof Error ? error.message : t('admin.login.failed')
    ElMessage.error(loginError.value)
    await loadAuthMethods()
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void loadAuthMethods()
})
</script>

<style scoped>
.login-container {
  position: relative;
  display: flex;
  min-height: 100vh;
  min-height: 100dvh;
  align-items: center;
  justify-content: center;
  padding: max(var(--space-2xl), env(safe-area-inset-top, 0px))
    max(var(--space-sm), env(safe-area-inset-right, 0px))
    max(var(--space-lg), env(safe-area-inset-bottom, 0px))
    max(var(--space-sm), env(safe-area-inset-left, 0px));
  overflow-x: hidden;
}

.login-toolbar {
  position: absolute;
  top: max(var(--space-md), env(safe-area-inset-top, 0px));
  right: max(var(--space-md), env(safe-area-inset-right, 0px));
  z-index: 2;
}

/* A single card on paper: the coral head rule is the binding edge the rest of
   the app carries down its left side. */
.login-card {
  width: 100%;
  max-width: 400px;
  padding: var(--space-lg) var(--space-md) var(--space-md);
  border: 1px solid var(--border-subtle);
  border-top: 2px solid var(--primary-color);
  border-radius: var(--radius-lg);
  background: var(--surface-page);
}

.login-header {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2xs);
  margin-bottom: var(--space-lg);
  text-align: center;
}

.login-header h1 {
  max-width: 100%;
  color: var(--text-primary);
  font-family: var(--font-display);
  font-size: var(--fs-display-sm);
  font-weight: 500;
  letter-spacing: var(--tracking-display);
  line-height: var(--leading-display);
  overflow-wrap: anywhere;
}

.login-header p {
  color: var(--text-secondary);
  font-size: var(--fs-body-sm);
}

.login-methods-loading {
  padding: var(--space-md) 0;
  color: var(--text-secondary);
  font-size: var(--fs-body-sm);
  text-align: center;
}

.passkey-login-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
  margin-bottom: var(--space-xs);
}

.passkey-only-banner {
  margin: 0;
  padding: var(--space-2xs) var(--space-xs);
  border: 1px solid var(--primary-border);
  border-radius: var(--radius-md);
  background: var(--primary-soft);
  color: var(--text-regular);
  font-size: var(--fs-caption);
  line-height: 1.5;
  text-align: center;
}

.mfa-hint-banner {
  margin-bottom: var(--space-md);
}

.mfa-reset-button {
  width: 100%;
  margin-left: 0 !important;
}

.passkey-browser-warning {
  margin: 0;
  padding: var(--space-2xs) var(--space-xs);
  border: 1px solid var(--warning-border);
  border-radius: var(--radius-md);
  background: var(--warning-soft);
  color: var(--warning-ink);
  font-size: var(--fs-caption);
  line-height: 1.5;
}

.login-method-divider {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  margin: var(--space-2xs) 0;
  color: var(--text-secondary);
  font-size: var(--fs-caption);
}

.login-method-divider::before,
.login-method-divider::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--border-subtle);
}

.password-toggle {
  display: inline-flex;
  width: 24px;
  height: 24px;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}

.password-toggle:hover {
  color: var(--text-primary);
}

.password-toggle:focus-visible {
  outline: 2px solid var(--primary-strong);
  outline-offset: 2px;
}

.form-item-glass {
  margin-bottom: var(--space-md);
}

.actions-row {
  margin: var(--space-md) 0 var(--space-2xs);
}

.login-button {
  width: 100%;
  min-height: 48px;
  font-size: var(--fs-title-sm);
}

.login-footer {
  margin-top: var(--space-xs);
  text-align: center;
}

.back-home-btn {
  color: var(--text-secondary) !important;
  font-size: var(--fs-body-sm);
  font-weight: 500;
}

.back-home-btn:hover {
  color: var(--primary-ink) !important;
}

@media (max-width: 767px) {
  .login-container {
    align-items: flex-start;
    padding-top: calc(max(var(--space-xs), env(safe-area-inset-top, 0px)) + 52px);
  }

  .login-toolbar {
    top: max(var(--space-xs), env(safe-area-inset-top, 0px));
    right: max(var(--space-xs), env(safe-area-inset-right, 0px));
  }

  .login-card {
    padding: var(--space-md) var(--space-sm);
  }
}
</style>

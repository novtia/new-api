package controller

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	novelaipool "github.com/QuantumNous/new-api/service/novelai_pool"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/operation_setting"

	"github.com/gin-gonic/gin"
	"github.com/shopspring/decimal"
)

type tokenAutoGroupsInput struct {
	Set    bool
	Groups []string
}

func (input *tokenAutoGroupsInput) UnmarshalJSON(data []byte) error {
	input.Set = true
	if strings.TrimSpace(string(data)) == "null" {
		input.Groups = nil
		return nil
	}
	return common.Unmarshal(data, &input.Groups)
}

type tokenRequest struct {
	model.Token
	AutoGroups tokenAutoGroupsInput `json:"auto_groups"`
	KeyKind    *string              `json:"key_kind"`
	// 指针区分“未传”和显式 false：新建时未传即开启，更新时未传则保留原值。
	AllowUserQuotaQuery *bool `json:"allow_user_quota_query"`
	// 公益密钥开关，仅管理员可设置；未传表示保持原值。
	IsPublicPool *bool `json:"is_public_pool"`
	// 公益密钥类型（llm / novelai）与划拨百分比（0 或 100 表示全部，1-99 表示按总额度比例划拨）。
	PublicPoolType   *string `json:"public_pool_type"`
	PoolQuotaPercent *int    `json:"pool_quota_percent"`
	// 公益密钥下每位访客的每日/每小时上限（额度单位，0 表示使用默认值）；未传表示保持原值。
	DailyCapQuota  *int `json:"daily_cap_quota"`
	HourlyCapQuota *int `json:"hourly_cap_quota"`
	// 公益密钥下每位访客的每日请求次数/图片张数上限（0 表示不限制）；未传表示保持原值。
	DailyCapCount          *int                     `json:"daily_cap_count"`
	DailyCapImages         *int                     `json:"daily_cap_images"`
	NovelAIPoolPolicyInput *novelaipool.PolicyInput `json:"novelai_pool_policy"`
}

const maxPoolCountCap = 1000000

// applyPoolLimits 把请求中的访客限额写入公益密钥。未传的字段保持原值；负数或超出范围会报错。
func applyPoolLimits(c *gin.Context, target *model.Token, request *tokenRequest) bool {
	if request.PublicPoolType != nil {
		poolType, ok := model.ParsePublicPoolType(*request.PublicPoolType)
		if !ok {
			common.ApiErrorMsg(c, "Invalid public key type")
			return false
		}
		target.PublicPoolType = poolType
	} else if target.PublicPoolType == "" {
		target.PublicPoolType = target.EffectiveKeyKind()
	}
	if target.PublicPoolType != target.EffectiveKeyKind() {
		common.ApiErrorMsg(c, "Public key type must match the API key kind")
		return false
	}
	isNovelAI := target.EffectiveKeyKind() == model.TokenKeyKindNovelAI
	if isNovelAI {
		if (request.DailyCapQuota != nil && *request.DailyCapQuota != 0) ||
			(request.HourlyCapQuota != nil && *request.HourlyCapQuota != 0) {
			common.ApiErrorMsg(c, "NovelAI keys do not use currency quota limits")
			return false
		}
		policy := model.ParseNovelAIPoolPolicy(target)
		if request.NovelAIPoolPolicyInput != nil {
			updatedPolicy, err := novelaipool.ApplyOfficialPolicyInput(policy, *request.NovelAIPoolPolicyInput)
			if err != nil {
				common.ApiErrorMsg(c, err.Error())
				return false
			}
			policy = updatedPolicy
		} else if request.PoolQuotaPercent != nil {
			if *request.PoolQuotaPercent <= 0 || *request.PoolQuotaPercent >= 100 {
				policy.ShareAllUsage = true
				policy.AllocatedUsagePercent = 100
			} else {
				policy.ShareAllUsage = false
				policy.AllocatedUsagePercent = float64(*request.PoolQuotaPercent)
			}
		}
		encoded, err := model.MarshalNovelAIPoolPolicy(policy)
		if err != nil {
			common.ApiErrorMsg(c, "Failed to encode NovelAI pool policy")
			return false
		}
		target.NovelAIPoolPolicy = encoded
		if policy.ShareAllUsage {
			target.PoolQuotaPercent = 100
		} else {
			target.PoolQuotaPercent = common.QuotaRound(policy.AllocatedUsagePercent)
		}
		target.UnlimitedQuota = true
		target.RemainQuota = 0
		target.DailyCapQuota = 0
		target.HourlyCapQuota = 0
	} else {
		maxQuota := maxTokenQuota()
		for _, field := range []struct {
			value *int
			dest  *int
		}{
			{request.DailyCapQuota, &target.DailyCapQuota},
			{request.HourlyCapQuota, &target.HourlyCapQuota},
		} {
			if field.value == nil {
				continue
			}
			if *field.value < 0 || *field.value > maxQuota {
				common.ApiErrorMsg(c, "Visitor limit is out of range")
				return false
			}
			*field.dest = *field.value
		}
	}
	for _, field := range []struct {
		value *int
		dest  *int
	}{
		{request.DailyCapCount, &target.DailyCapCount},
		{request.DailyCapImages, &target.DailyCapImages},
	} {
		if field.value == nil {
			continue
		}
		if *field.value < 0 || *field.value > maxPoolCountCap {
			common.ApiErrorMsg(c, "Visitor limit is out of range")
			return false
		}
		*field.dest = *field.value
	}
	return true
}

// validatePublicPoolToggle 校验“设为公益密钥”的请求：仅管理员、访客 Key 不能作为公益密钥、LLM 公益密钥必须有额度上限。
func validatePublicPoolToggle(c *gin.Context, target *model.Token, unlimited, isNovelAI bool) bool {
	if c.GetInt("role") < common.RoleAdminUser {
		common.ApiErrorMsg(c, "Only administrators can mark a key as public")
		return false
	}
	if target != nil && target.PoolParentId != 0 {
		common.ApiErrorMsg(c, "A key claimed from a public pool cannot itself be a public key")
		return false
	}
	if !isNovelAI && unlimited {
		common.ApiErrorMsg(c, "A public key must have a quota limit; unlimited keys cannot be shared")
		return false
	}
	return true
}

type tokenResponse struct {
	*model.Token
	AutoGroups         []string `json:"auto_groups"`
	PoolBudgetQuota    int      `json:"pool_budget_quota"`
	PoolAvailableQuota int      `json:"pool_available_quota"`
	PoolReservedQuota  int      `json:"pool_reserved_quota"`
}

func maxTokenQuota() int {
	quota, err := common.WalletQuotaFromDecimalStrict(
		decimal.NewFromInt(1_000_000_000).Mul(decimal.NewFromFloat(common.QuotaPerUnit)),
	)
	if err != nil {
		return common.MaxWalletQuota
	}
	return quota
}

func buildMaskedTokenResponse(token *model.Token) *tokenResponse {
	if token == nil {
		return nil
	}
	maskedToken := *token
	maskedToken.Key = token.GetMaskedKey()
	maskedToken.KeyKind = token.EffectiveKeyKind()
	maskedToken.KeyPrefix = token.EffectiveKeyPrefix()
	autoGroups, err := token.GetAutoGroups()
	if err != nil {
		common.SysError(common.LogText("failed to parse auto groups for token %d: %v", token.Id, err))
		autoGroups = nil
	}
	if len(autoGroups) == 0 {
		autoGroups = nil
	}
	resp := &tokenResponse{Token: &maskedToken, AutoGroups: autoGroups}
	if token.IsPublicPool && !token.UnlimitedQuota {
		total := max(token.RemainQuota, 0) + max(token.UsedQuota, 0)
		budget, bounded := model.PublicPoolBudgetQuota(token)
		if bounded {
			resp.PoolBudgetQuota = budget
			resp.PoolReservedQuota = max(total-budget, 0)
		} else {
			resp.PoolBudgetQuota = total
			resp.PoolReservedQuota = 0
		}
		resp.PoolAvailableQuota = model.PublicPoolAvailableQuota(token)
	}
	return resp
}

func buildMaskedTokenResponses(tokens []*model.Token) []*tokenResponse {
	maskedTokens := make([]*tokenResponse, 0, len(tokens))
	for _, token := range tokens {
		maskedTokens = append(maskedTokens, buildMaskedTokenResponse(token))
	}
	return maskedTokens
}

func getTokenRequestUserGroup(c *gin.Context) (string, error) {
	if userGroup := common.GetContextKeyString(c, constant.ContextKeyUserGroup); userGroup != "" {
		return userGroup, nil
	}
	if userGroup := c.GetString("group"); userGroup != "" {
		return userGroup, nil
	}
	return model.GetUserGroup(c.GetInt("id"), false)
}

func setTokenAutoGroups(c *gin.Context, token *model.Token, groups []string) bool {
	if len(groups) == 0 {
		if err := token.SetAutoGroups(nil); err != nil {
			common.ApiError(c, err)
			return false
		}
		return true
	}
	if token.EffectiveKeyKind() != model.TokenKeyKindLLM {
		common.ApiErrorMsg(c, "NovelAI keys cannot configure Auto groups")
		return false
	}

	maxCount := setting.GetMaxTokenAutoGroups()
	if len(groups) > maxCount {
		common.ApiErrorT(c, "A token can select at most {{max}} Auto groups", map[string]any{"max": maxCount})
		return false
	}

	userGroup, err := getTokenRequestUserGroup(c)
	if err != nil {
		common.ApiError(c, err)
		return false
	}
	seen := make(map[string]struct{}, len(groups))
	for _, group := range groups {
		if strings.EqualFold(strings.TrimSpace(group), model.TokenKeyKindNovelAI) {
			common.ApiErrorMsg(c, "LLM keys cannot include the novelai group in Auto groups")
			return false
		}
		if _, ok := seen[group]; ok {
			common.ApiErrorT(c, "Auto group {{group}} is duplicated", map[string]any{"group": group})
			return false
		}
		seen[group] = struct{}{}
		if !service.IsUserSelectableGroup(userGroup, group) {
			common.ApiErrorT(c, "Auto group {{group}} is unavailable or unauthorized", map[string]any{"group": group})
			return false
		}
	}

	if err := token.SetAutoGroups(groups); err != nil {
		common.ApiError(c, err)
		return false
	}
	return true
}

func parseOptionalTokenKindQuery(c *gin.Context) (string, bool) {
	rawKind := strings.TrimSpace(c.Query("kind"))
	if rawKind == "" {
		return "", true
	}
	kind, ok := model.ParseTokenKeyKind(rawKind)
	if !ok {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid token kind"))
		return "", false
	}
	return kind, true
}

func GetAllTokens(c *gin.Context) {
	userId := c.GetInt("id")
	keyKind, ok := parseOptionalTokenKindQuery(c)
	if !ok {
		return
	}
	pageInfo := common.GetPageQuery(c)
	tokens, err := model.GetAllUserTokensByKind(userId, keyKind, pageInfo.GetStartIdx(), pageInfo.GetPageSize())
	if err != nil {
		common.ApiError(c, err)
		return
	}
	total, err := model.CountUserTokensByKind(userId, keyKind)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(buildMaskedTokenResponses(tokens))
	common.ApiSuccess(c, pageInfo)
}

func SearchTokens(c *gin.Context) {
	userId := c.GetInt("id")
	keyKind, ok := parseOptionalTokenKindQuery(c)
	if !ok {
		return
	}
	keyword := c.Query("keyword")
	token := c.Query("token")

	pageInfo := common.GetPageQuery(c)

	tokens, total, err := model.SearchUserTokensByKind(userId, keyKind, keyword, token, pageInfo.GetStartIdx(), pageInfo.GetPageSize())
	if err != nil {
		common.ApiError(c, err)
		return
	}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(buildMaskedTokenResponses(tokens))
	common.ApiSuccess(c, pageInfo)
}

func GetToken(c *gin.Context) {
	id, err := strconv.Atoi(c.Param("id"))
	userId := c.GetInt("id")
	if err != nil {
		common.ApiError(c, err)
		return
	}
	token, err := model.GetTokenByIds(id, userId)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, buildMaskedTokenResponse(token))
}

func GetTokenAutoGroups(c *gin.Context) {
	userGroup, err := getTokenRequestUserGroup(c)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, gin.H{
		"groups":    service.GetUserAutoGroup(userGroup),
		"max_count": setting.GetMaxTokenAutoGroups(),
	})
}

func GetTokenKey(c *gin.Context) {
	id, err := strconv.Atoi(c.Param("id"))
	userId := c.GetInt("id")
	if err != nil {
		common.ApiError(c, err)
		return
	}
	token, err := model.GetTokenByIds(id, userId)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	params := tokenAuditParams(c)
	params["id"], params["name"], params["key_kind"] = token.Id, token.Name, token.EffectiveKeyKind()
	common.SetContextKey(c, constant.ContextKeyTokenAuditSucceeded, true)
	common.ApiSuccess(c, gin.H{
		"key":        token.GetFullKey(),
		"key_kind":   token.EffectiveKeyKind(),
		"key_prefix": token.EffectiveKeyPrefix(),
	})
}

func GetTokenStatus(c *gin.Context) {
	tokenId := c.GetInt("token_id")
	userId := c.GetInt("id")
	token, err := model.GetTokenByIds(tokenId, userId)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	expiredAt := token.ExpiredTime
	if expiredAt == -1 {
		expiredAt = 0
	}
	c.JSON(http.StatusOK, gin.H{
		"object":          "credit_summary",
		"total_granted":   token.RemainQuota,
		"total_used":      0, // not supported currently
		"total_available": token.RemainQuota,
		"expires_at":      expiredAt * 1000,
	})
}

func GetTokenUsage(c *gin.Context) {
	tokenKey := c.GetString("token_key")
	if tokenKey == "" {
		c.JSON(http.StatusUnauthorized, gin.H{
			"success": false,
			"message": "Invalid Bearer token",
		})
		return
	}

	token, err := model.GetTokenByKey(tokenKey, false)
	if err != nil {
		common.SysError(common.LogText("failed to get token by key: %s", err.Error()))
		common.ApiErrorI18n(c, i18n.MsgTokenGetInfoFailed)
		return
	}

	expiredAt := token.ExpiredTime
	if expiredAt == -1 {
		expiredAt = 0
	}

	if token.EffectiveKeyKind() == model.TokenKeyKindNovelAI {
		data := gin.H{
			"object":               "token_usage",
			"name":                 token.Name,
			"key_kind":             model.TokenKeyKindNovelAI,
			"key_prefix":           token.EffectiveKeyPrefix(),
			"model_limits":         token.GetModelLimitsMap(),
			"model_limits_enabled": token.ModelLimitsEnabled,
			"expires_at":           expiredAt,
		}
		if info, ok := model.GetPoolChildInfoByID(token.Id, time.Now()); ok {
			data["public_pool"] = gin.H{
				"is_pool_child":     info.IsPoolChild,
				"pool_type":         model.PublicPoolTypeNovelAI,
				"reset_at":          info.ResetAt,
				"pool_available":    info.PoolAvailable,
				"daily_cap_count":   info.DailyCapCount,
				"daily_used_count":  info.DailyUsedCount,
				"daily_cap_images":  info.DailyCapImages,
				"daily_used_images": info.DailyUsedImages,
			}
		}
		c.JSON(http.StatusOK, gin.H{
			"success": true,
			"message": "",
			"data":    data,
		})
		return
	}

	data := gin.H{
		"object":               "token_usage",
		"name":                 token.Name,
		"key_kind":             token.EffectiveKeyKind(),
		"key_prefix":           token.EffectiveKeyPrefix(),
		"total_granted":        token.RemainQuota + token.UsedQuota,
		"total_used":           token.UsedQuota,
		"total_available":      token.RemainQuota,
		"unlimited_quota":      token.UnlimitedQuota,
		"model_limits":         token.GetModelLimitsMap(),
		"model_limits_enabled": token.ModelLimitsEnabled,
		"expires_at":           expiredAt,
	}
	// 访客公益 Key：返回每日/每小时限额的使用情况，供余额页展示。
	if info, ok := model.GetPoolChildInfoByID(token.Id, time.Now()); ok {
		data["public_pool"] = info
	}
	// 用户额度只在令牌允许时返回；IP 白名单已由 TokenAuthReadOnly 检查。
	if token.AllowUserQuotaQuery {
		userQuota, err := model.GetUserQuota(token.UserId, false)
		var userUsedQuota int
		if err == nil {
			userUsedQuota, err = model.GetUserUsedQuota(token.UserId)
		}
		if err != nil {
			common.SysError(common.LogText("failed to get user quota: %s", err.Error()))
			common.ApiErrorI18n(c, i18n.MsgTokenGetInfoFailed)
			return
		}
		data["user_quota"] = gin.H{
			"total_available": userQuota,
			"total_used":      userUsedQuota,
		}
	}

	c.JSON(http.StatusOK, gin.H{
		"code":    true,
		"message": "ok",
		"data":    data,
	})
}

func AddToken(c *gin.Context) {
	request := tokenRequest{}
	err := c.ShouldBindJSON(&request)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	token := request.Token
	if len(token.Name) > 50 {
		common.ApiErrorT(c, "Token name is too long")
		return
	}
	params := tokenAuditParams(c)
	params["name"] = token.Name
	// 检查用户令牌数量是否已达上限
	maxTokens := operation_setting.GetMaxUserTokens()
	count, err := model.CountUserTokens(c.GetInt("id"))
	if err != nil {
		common.ApiError(c, err)
		return
	}
	if int(count) >= maxTokens {
		common.ApiErrorT(c, "Maximum number of tokens reached ({{max}})", map[string]any{"max": maxTokens})
		return
	}
	trimmedGroup := strings.TrimSpace(token.Group)
	isNovelAIGroup := strings.EqualFold(trimmedGroup, model.TokenKeyKindNovelAI)
	requestedPoolType := ""
	if request.PublicPoolType != nil {
		parsedPoolType, ok := model.ParsePublicPoolType(*request.PublicPoolType)
		if !ok {
			common.ApiErrorMsg(c, "Invalid public key type")
			return
		}
		requestedPoolType = parsedPoolType
	}
	keyKind := model.TokenKeyKindLLM
	if request.KeyKind != nil && strings.TrimSpace(*request.KeyKind) != "" {
		parsedKind, ok := model.ParseTokenKeyKind(*request.KeyKind)
		if !ok {
			common.ApiErrorMsg(c, "Invalid token kind")
			return
		}
		keyKind = parsedKind
	} else if isNovelAIGroup || requestedPoolType == model.PublicPoolTypeNovelAI {
		keyKind = model.TokenKeyKindNovelAI
	}
	token.KeyKind = keyKind
	token.KeyPrefix = model.DefaultKeyPrefixForKind(keyKind)
	if keyKind == model.TokenKeyKindNovelAI {
		// NovelAI keys are completely decoupled from USD quota billing.
		if !token.UnlimitedQuota && token.RemainQuota != 0 {
			common.ApiErrorMsg(c, "NovelAI keys do not use currency quota limits")
			return
		}
		token.UnlimitedQuota = true
		token.RemainQuota = 0
		if trimmedGroup == "" {
			trimmedGroup = model.TokenKeyKindNovelAI
		} else if !isNovelAIGroup {
			common.ApiErrorMsg(c, "NovelAI keys must use the novelai group")
			return
		}
		token.Group = model.TokenKeyKindNovelAI
		token.CrossGroupRetry = false
		_ = token.SetAutoGroups(nil)
	} else {
		// 非无限额度时，检查额度值是否超出有效范围
		if !token.UnlimitedQuota {
			if token.RemainQuota < 0 {
				common.ApiErrorT(c, "Quota value cannot be negative")
				return
			}
			maxQuotaValue := maxTokenQuota()
			if token.RemainQuota > maxQuotaValue {
				common.ApiErrorT(c, "Quota value exceeds valid range, maximum is {{max}}", map[string]any{"max": logger.FormatQuota(maxQuotaValue)})
				return
			}
		}
		if isNovelAIGroup {
			common.ApiErrorMsg(c, "LLM keys cannot use the novelai group")
			return
		}
		token.Group = trimmedGroup
		if token.Group == "auto" {
			if !setTokenAutoGroups(c, &token, request.AutoGroups.Groups) {
				return
			}
		} else {
			token.CrossGroupRetry = false
			_ = token.SetAutoGroups(nil)
		}
	}
	key, err := common.GenerateKey()
	if err != nil {
		common.ApiErrorT(c, "Failed to generate token")
		common.SysLog(common.LogText("failed to generate token key: %s", err.Error()))
		return
	}
	cleanToken := model.Token{
		UserId:             c.GetInt("id"),
		Name:               token.Name,
		Key:                key,
		KeyKind:            token.KeyKind,
		KeyPrefix:          token.KeyPrefix,
		CreatedTime:        common.GetTimestamp(),
		AccessedTime:       common.GetTimestamp(),
		ExpiredTime:        token.ExpiredTime,
		RemainQuota:        token.RemainQuota,
		UnlimitedQuota:     token.UnlimitedQuota,
		ModelLimitsEnabled: token.ModelLimitsEnabled,
		ModelLimits:        token.ModelLimits,
		AllowIps:           token.AllowIps,
		Group:              token.Group,
		CrossGroupRetry:    token.CrossGroupRetry,
		AutoGroups:         token.AutoGroups,
	}
	cleanToken.AllowUserQuotaQuery = request.AllowUserQuotaQuery == nil || *request.AllowUserQuotaQuery
	if request.IsPublicPool != nil && *request.IsPublicPool {
		if !validatePublicPoolToggle(c, nil, cleanToken.UnlimitedQuota, cleanToken.KeyKind == model.TokenKeyKindNovelAI) {
			return
		}
		cleanToken.IsPublicPool = true
		if !applyPoolLimits(c, &cleanToken, &request) {
			return
		}
	}
	err = cleanToken.Insert()
	if err != nil {
		common.ApiError(c, err)
		return
	}
	params["id"] = cleanToken.Id
	params["key_kind"] = cleanToken.KeyKind
	common.SetContextKey(c, constant.ContextKeyTokenAuditSucceeded, true)
	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"message": "",
	})
}

func DeleteToken(c *gin.Context) {
	id, _ := strconv.Atoi(c.Param("id"))
	userId := c.GetInt("id")
	token, err := model.GetTokenByIds(id, userId)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	params := tokenAuditParams(c)
	params["id"], params["name"], params["key_kind"] = token.Id, token.Name, token.EffectiveKeyKind()
	err = token.Delete()
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.SetContextKey(c, constant.ContextKeyTokenAuditSucceeded, true)
	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"message": "",
	})
}

func UpdateToken(c *gin.Context) {
	userId := c.GetInt("id")
	statusOnly := c.Query("status_only")
	request := tokenRequest{}
	err := c.ShouldBindJSON(&request)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	token := request.Token
	params := tokenAuditParams(c)
	if token.Id > 0 {
		params["id"] = token.Id
	}
	if len(token.Name) > 50 {
		common.ApiErrorT(c, "Token name is too long")
		return
	}
	cleanToken, err := model.GetTokenByIds(token.Id, userId)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	params["name"] = cleanToken.Name
	existingKind := cleanToken.EffectiveKeyKind()
	isNovelAI := existingKind == model.TokenKeyKindNovelAI
	params["key_kind"] = existingKind
	if request.KeyKind != nil && strings.TrimSpace(*request.KeyKind) != "" {
		requestedKind, ok := model.ParseTokenKeyKind(*request.KeyKind)
		if !ok {
			common.ApiErrorMsg(c, "Invalid token kind")
			return
		}
		if requestedKind != existingKind {
			common.ApiErrorMsg(c, "API key kind cannot be changed")
			return
		}
	}
	if !isNovelAI && !token.UnlimitedQuota && statusOnly == "" {
		if token.RemainQuota < 0 {
			common.ApiErrorT(c, "Quota value cannot be negative")
			return
		}
		maxQuotaValue := maxTokenQuota()
		if token.RemainQuota > maxQuotaValue {
			common.ApiErrorT(c, "Quota value exceeds valid range, maximum is {{max}}", map[string]any{"max": logger.FormatQuota(maxQuotaValue)})
			return
		}
	}
	if isNovelAI && statusOnly == "" && !token.UnlimitedQuota && token.RemainQuota != 0 {
		common.ApiErrorMsg(c, "NovelAI keys do not use currency quota limits")
		return
	}
	previous := *cleanToken
	if token.Status == common.TokenStatusEnabled {
		if cleanToken.Status == common.TokenStatusExpired && cleanToken.ExpiredTime <= common.GetTimestamp() && cleanToken.ExpiredTime != -1 {
			common.ApiErrorT(c, "Token has expired and cannot be enabled. Please modify the expiration time or set it to never expire")
			return
		}
		if !isNovelAI && cleanToken.Status == common.TokenStatusExhausted && cleanToken.RemainQuota <= 0 && !cleanToken.UnlimitedQuota {
			common.ApiErrorT(c, "Token quota is exhausted and cannot be enabled. Please modify the remaining quota or set it to unlimited")
			return
		}
	}
	if statusOnly != "" {
		cleanToken.Status = token.Status
	} else {
		// If you add more fields, please also update token.Update()
		cleanToken.Name = token.Name
		cleanToken.ExpiredTime = token.ExpiredTime
		if isNovelAI {
			cleanToken.RemainQuota = 0
			cleanToken.UnlimitedQuota = true
			cleanToken.DailyCapQuota = 0
			cleanToken.HourlyCapQuota = 0
		} else {
			cleanToken.RemainQuota = token.RemainQuota
			cleanToken.UnlimitedQuota = token.UnlimitedQuota
		}
		cleanToken.ModelLimitsEnabled = token.ModelLimitsEnabled
		cleanToken.ModelLimits = token.ModelLimits
		cleanToken.AllowIps = token.AllowIps
		if request.AllowUserQuotaQuery != nil {
			cleanToken.AllowUserQuotaQuery = *request.AllowUserQuotaQuery
		}
		if request.IsPublicPool != nil && *request.IsPublicPool != cleanToken.IsPublicPool {
			if *request.IsPublicPool && !validatePublicPoolToggle(c, cleanToken, cleanToken.UnlimitedQuota, isNovelAI) {
				return
			}
			if !*request.IsPublicPool && c.GetInt("role") < common.RoleAdminUser {
				common.ApiErrorMsg(c, "Only administrators can change public key status")
				return
			}
			cleanToken.IsPublicPool = *request.IsPublicPool
		}
		if cleanToken.IsPublicPool && !isNovelAI && cleanToken.UnlimitedQuota {
			common.ApiErrorMsg(c, "A public key must have a quota limit; unlimited keys cannot be shared")
			return
		}
		if cleanToken.IsPublicPool {
			if c.GetInt("role") < common.RoleAdminUser && (request.PublicPoolType != nil || request.PoolQuotaPercent != nil || request.DailyCapQuota != nil || request.HourlyCapQuota != nil || request.DailyCapCount != nil || request.DailyCapImages != nil || request.NovelAIPoolPolicyInput != nil) {
				common.ApiErrorMsg(c, "Only administrators can change public key limits")
				return
			}
			if !applyPoolLimits(c, cleanToken, &request) {
				return
			}
		}
		trimmedGroup := strings.TrimSpace(token.Group)
		isNovelAIGroup := strings.EqualFold(trimmedGroup, model.TokenKeyKindNovelAI)
		if existingKind == model.TokenKeyKindNovelAI {
			if trimmedGroup != "" && !isNovelAIGroup {
				common.ApiErrorMsg(c, "NovelAI keys must remain in the novelai group")
				return
			}
			cleanToken.Group = model.TokenKeyKindNovelAI
			cleanToken.CrossGroupRetry = false
			_ = cleanToken.SetAutoGroups(nil)
		} else {
			if isNovelAIGroup {
				common.ApiErrorMsg(c, "LLM keys cannot use the novelai group")
				return
			}
			cleanToken.Group = trimmedGroup
			cleanToken.CrossGroupRetry = token.CrossGroupRetry
			if cleanToken.Group != "auto" {
				cleanToken.CrossGroupRetry = false
				_ = cleanToken.SetAutoGroups(nil)
			} else if request.AutoGroups.Set {
				if !setTokenAutoGroups(c, cleanToken, request.AutoGroups.Groups) {
					return
				}
			}
		}
	}
	err = cleanToken.Update()
	if err != nil {
		common.ApiError(c, err)
		return
	}
	if cleanToken.IsPublicPool && statusOnly == "" {
		// 管理员调整访客限额后，立即同步给已领取的访客 Key。
		if err := model.PropagatePoolLimits(cleanToken); err != nil {
			common.SysError(common.LogText("failed to propagate public pool limits for token %d: %v", cleanToken.Id, err))
		}
	}
	params["name"] = cleanToken.Name
	if statusOnly != "" {
		params["from"], params["to"] = previous.Status, cleanToken.Status
	} else {
		changedFields := []string{}
		for _, field := range []struct {
			name    string
			changed bool
		}{
			{"name", previous.Name != cleanToken.Name},
			{"expired_time", previous.ExpiredTime != cleanToken.ExpiredTime},
			{"remain_quota", previous.RemainQuota != cleanToken.RemainQuota},
			{"unlimited_quota", previous.UnlimitedQuota != cleanToken.UnlimitedQuota},
			{"model_limits_enabled", previous.ModelLimitsEnabled != cleanToken.ModelLimitsEnabled},
			{"model_limits", previous.ModelLimits != cleanToken.ModelLimits},
			{"allow_ips", (previous.AllowIps == nil) != (cleanToken.AllowIps == nil) ||
				(previous.AllowIps != nil && cleanToken.AllowIps != nil && *previous.AllowIps != *cleanToken.AllowIps)},
			{"allow_user_quota_query", previous.AllowUserQuotaQuery != cleanToken.AllowUserQuotaQuery},
			{"is_public_pool", previous.IsPublicPool != cleanToken.IsPublicPool},
			{"public_pool_type", previous.PublicPoolType != cleanToken.PublicPoolType},
			{"pool_quota_percent", previous.PoolQuotaPercent != cleanToken.PoolQuotaPercent},
			{"public_pool_limits", previous.DailyCapQuota != cleanToken.DailyCapQuota || previous.HourlyCapQuota != cleanToken.HourlyCapQuota ||
				previous.DailyCapCount != cleanToken.DailyCapCount || previous.DailyCapImages != cleanToken.DailyCapImages},
			{"group", previous.Group != cleanToken.Group},
			{"cross_group_retry", previous.CrossGroupRetry != cleanToken.CrossGroupRetry},
			{"auto_groups", previous.AutoGroups != cleanToken.AutoGroups},
		} {
			if field.changed {
				changedFields = append(changedFields, field.name)
			}
		}
		params["changed_fields"] = changedFields
	}
	common.SetContextKey(c, constant.ContextKeyTokenAuditSucceeded, true)
	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"message": "",
		"data":    buildMaskedTokenResponse(cleanToken),
	})
}

type TokenBatch struct {
	Ids []int `json:"ids"`
}

func DeleteTokenBatch(c *gin.Context) {
	tokenBatch := TokenBatch{}
	if err := c.ShouldBindJSON(&tokenBatch); err != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	params := tokenBatchAuditParams(c, tokenBatch.Ids)
	if len(tokenBatch.Ids) == 0 {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	userId := c.GetInt("id")
	count, err := model.BatchDeleteTokens(tokenBatch.Ids, userId)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	params["count"] = count
	common.SetContextKey(c, constant.ContextKeyTokenAuditSucceeded, true)
	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"message": "",
		"data":    count,
	})
}

func GetTokenKeysBatch(c *gin.Context) {
	tokenBatch := TokenBatch{}
	if err := c.ShouldBindJSON(&tokenBatch); err != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	params := tokenBatchAuditParams(c, tokenBatch.Ids)
	if len(tokenBatch.Ids) == 0 {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	if len(tokenBatch.Ids) > 100 {
		common.ApiErrorT(c, "Too many items in batch request, maximum is {{max}}", map[string]any{"max": 100})
		return
	}
	userId := c.GetInt("id")
	tokens, err := model.GetTokenKeysByIds(tokenBatch.Ids, userId)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	keysMap := make(map[int]string)
	prefixesMap := make(map[int]string)
	kindCounts := make(map[string]int)
	returnedIDs := make([]int, 0, len(tokens))
	for _, t := range tokens {
		keysMap[t.Id] = t.GetFullKey()
		prefixesMap[t.Id] = t.EffectiveKeyPrefix()
		kindCounts[t.EffectiveKeyKind()]++
		returnedIDs = append(returnedIDs, t.Id)
	}
	params["count"] = len(tokens)
	params["returned_ids"] = returnedIDs
	params["key_kind_counts"] = kindCounts
	common.SetContextKey(c, constant.ContextKeyTokenAuditSucceeded, true)
	common.ApiSuccess(c, gin.H{"keys": keysMap, "prefixes": prefixesMap})
}

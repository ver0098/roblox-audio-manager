--[[
	Roblox Audio Manager - Studio companion plugin
	Install: copy this file to %LOCALAPPDATA%\Roblox\Plugins\RobloxAudioManager.lua
	(or use "Install Studio plugin" in the desktop app's Settings), then restart Studio.

	The plugin scans Sound instances and talks to the desktop app on 127.0.0.1
	(port 47824 by default) using the pairing token from Settings > Studio bridge.
	It never changes a Sound.SoundId without your explicit confirmation, and it
	saves a backup before replacing so you can undo.
]]

local PLUGIN_NAME = "Roblox Audio Manager"
local DEFAULT_PORT = 47824

local HttpService = game:GetService("HttpService")
local Selection = game:GetService("Selection")
local ChangeHistoryService = game:GetService("ChangeHistoryService")

local toolbar = plugin:CreateToolbar(PLUGIN_NAME)
local toggleButton = toolbar:CreateButton("Audio Manager", "Scan Sound IDs and apply migrated audio IDs", "rbxassetid://4458901886")
toggleButton.ClickableWhenPluginEnabled = true

local widgetInfo = DockWidgetPluginGuiInfo.new(Enum.InitialDockState.Right, false, false, 390, 640, 320, 480)
local widget = plugin:CreateDockWidgetPluginGui("RobloxAudioManager", widgetInfo)
widget.Title = PLUGIN_NAME
widget.Name = "RobloxAudioManager"

-- ---------------------------------------------------------------------------
-- State
-- ---------------------------------------------------------------------------
type Entry = { name: string, path: string, names: { string }, soundId: string, assetId: string?, container: string }
type Scan = { entries: { Entry }, sounds: { any }, source: string }
type MappingRow = { oldAssetId: string, newAssetId: string, oldName: string, sounds: { any }, selected: boolean, count: number }

local token: string = tostring(plugin:GetSetting("RAM_Token") or "")
local port: number = tonumber(plugin:GetSetting("RAM_Port")) or DEFAULT_PORT
local currentScan: Scan? = nil
local mappings: { any }? = nil
local previewRows: { MappingRow }? = nil
local confirmPending = false
local pendingCount = 0

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
local function trim(s: string): string
	return (string.gsub(s, "^%s*(.-)%s*$", "%1"))
end

local function parseAssetId(raw: any): string?
	local s = tostring(raw or "")
	local id = string.match(s, "rbxassetid://(%d+)") or string.match(s, "[?&]id=(%d+)")
	if not id then id = string.match(s, "^%s*(%d+)%s*$") end
	return id
end

local function pathNames(inst: any): { string }
	local names = {}
	local cur = inst
	while cur and cur ~= game do
		table.insert(names, 1, cur.Name)
		cur = cur.Parent
	end
	return names
end

local function joinPath(names: { string }): string
	return table.concat(names, ".")
end

local function resolveByNames(names: { string }): any?
	local cur: any = game
	for _, n in ipairs(names) do
		local nextInst = cur:FindFirstChild(n)
		if not nextInst then
			return nil
		end
		cur = nextInst
	end
	return cur
end

local function soundIdValue(assetId: string): any
	if Content and Content.fromAssetId then
		local ok, value = pcall(function()
			return Content.fromAssetId(tonumber(assetId))
		end)
		if ok and value ~= nil then
			return value
		end
	end
	return "rbxassetid://" .. tostring(assetId)
end

local function restoreSoundId(sound: any, rawSoundId: string, oldAssetId: string?): boolean
	local ok = pcall(function()
		sound.SoundId = rawSoundId
	end)
	if ok then
		return true
	end
	if oldAssetId then
		ok = pcall(function()
			sound.SoundId = soundIdValue(oldAssetId)
		end)
		if ok then
			return true
		end
	end
	if Content and Content.fromUri then
		ok = pcall(function()
			sound.SoundId = Content.fromUri(rawSoundId)
		end)
		return ok
	end
	return false
end

local function buildEntries(sounds: { any }): { Entry }
	local entries: { Entry } = {}
	for _, s in ipairs(sounds) do
		local names = pathNames(s)
		local raw = tostring(s.SoundId)
		table.insert(entries, {
			name = s.Name,
			path = joinPath(names),
			names = names,
			soundId = raw,
			assetId = parseAssetId(raw),
			container = names[1] or "",
		})
	end
	return entries
end

local function collectSounds(roots: { any }, seen: { [any]: boolean }): { any }
	local sounds: { any } = {}
	for _, root in ipairs(roots) do
		if root:IsA("Sound") and not seen[root] then
			seen[root] = true
			table.insert(sounds, root)
		end
		for _, d in ipairs(root:GetDescendants()) do
			if d:IsA("Sound") and not seen[d] then
				seen[d] = true
				table.insert(sounds, d)
			end
		end
	end
	return sounds
end

local function httpRequest(method: string, path: string, body: any?): (boolean, any)
	local url = string.format("http://127.0.0.1:%d%s", port, path)
	local ok, res = pcall(function()
		return HttpService:RequestAsync({
			Url = url,
			Method = method,
			Headers = {
				["Content-Type"] = "application/json",
				["x-ram-token"] = token,
			},
			Body = if body ~= nil then HttpService:JSONEncode(body) else nil,
		})
	end)
	if not ok then
		return false, tostring(res)
	end
	if not res.Success then
		local message = tostring(res.StatusCode)
		pcall(function()
			local decoded = HttpService:JSONDecode(res.Body)
			if decoded and decoded.error then
				message ..= " " .. tostring(decoded.error)
			end
		end)
		return false, message
	end
	local decodedOk, data = pcall(function()
		return HttpService:JSONDecode(res.Body)
	end)
	if not decodedOk then
		return false, "The app sent an unreadable response."
	end
	return true, data
end

local function loadBackup(): { any }
	local raw = plugin:GetSetting("RAM_Backup")
	if type(raw) ~= "string" or raw == "" then
		return {}
	end
	local ok, list = pcall(function()
		return HttpService:JSONDecode(raw)
	end)
	if ok and type(list) == "table" then
		return list
	end
	return {}
end

local function saveBackup(list: { any })
	plugin:SetSetting("RAM_Backup", HttpService:JSONEncode(list))
end

-- ---------------------------------------------------------------------------
-- UI
-- ---------------------------------------------------------------------------
local root = Instance.new("Frame")
root.Size = UDim2.fromScale(1, 1)
root.BackgroundColor3 = Color3.fromRGB(15, 17, 22)
root.BorderSizePixel = 0
root.Parent = widget

local padding = Instance.new("UIPadding")
padding.PaddingTop = UDim.new(0, 12)
padding.PaddingBottom = UDim.new(0, 12)
padding.PaddingLeft = UDim.new(0, 12)
padding.PaddingRight = UDim.new(0, 12)
padding.Parent = root

local layout = Instance.new("UIListLayout")
layout.SortOrder = Enum.SortOrder.LayoutOrder
layout.Padding = UDim.new(0, 6)
layout.FillDirection = Enum.FillDirection.Vertical
layout.Parent = root

local function styleButton(button: TextButton, text: string, height: number)
	button.Text = text
	button.Size = UDim2.new(1, 0, 0, height or 30)
	button.BackgroundColor3 = Color3.fromRGB(32, 37, 48)
	button.TextColor3 = Color3.fromRGB(230, 233, 239)
	button.Font = Enum.Font.GothamMedium
	button.TextSize = 13
	button.AutoButtonColor = true
	button.BorderSizePixel = 0
	button.Parent = root
	local corner = Instance.new("UICorner")
	corner.CornerRadius = UDim.new(0, 6)
	corner.Parent = button
	return button
end

local function makeButton(text: string, order: number, onClick: () -> ()): TextButton
	local button = Instance.new("TextButton")
	button.LayoutOrder = order
	styleButton(button, text, 30)
	button.MouseButton1Click:Connect(function()
		local ok, err = xpcall(onClick, debug.traceback)
		if not ok then
			setStatus("Error: " .. tostring(err))
		end
	end)
	return button
end

local title = Instance.new("TextLabel")
title.LayoutOrder = 1
title.Size = UDim2.new(1, 0, 0, 24)
title.BackgroundTransparency = 1
title.Text = PLUGIN_NAME
title.Font = Enum.Font.GothamBold
title.TextSize = 16
title.TextColor3 = Color3.fromRGB(240, 242, 246)
title.TextXAlignment = Enum.TextXAlignment.Left
title.Parent = root

local connLabel = Instance.new("TextLabel")
connLabel.LayoutOrder = 2
connLabel.Size = UDim2.new(1, 0, 0, 16)
connLabel.BackgroundTransparency = 1
connLabel.Text = "Desktop app pairing token and port (Settings > Studio bridge)"
connLabel.Font = Enum.Font.Gotham
connLabel.TextSize = 11
connLabel.TextColor3 = Color3.fromRGB(143, 152, 168)
connLabel.TextXAlignment = Enum.TextXAlignment.Left
connLabel.Parent = root

local tokenBox = Instance.new("TextBox")
tokenBox.LayoutOrder = 3
tokenBox.Size = UDim2.new(1, 0, 0, 28)
tokenBox.BackgroundColor3 = Color3.fromRGB(24, 28, 36)
tokenBox.TextColor3 = Color3.fromRGB(230, 233, 239)
tokenBox.PlaceholderText = "Pairing token"
tokenBox.PlaceholderColor3 = Color3.fromRGB(110, 118, 132)
tokenBox.Font = Enum.Font.Code
tokenBox.TextSize = 12
tokenBox.Text = token
tokenBox.ClearTextOnFocus = false
tokenBox.Parent = root
local tokenCorner = Instance.new("UICorner")
tokenCorner.CornerRadius = UDim.new(0, 6)
tokenCorner.Parent = tokenBox

local portRow = Instance.new("Frame")
portRow.LayoutOrder = 4
portRow.Size = UDim2.new(1, 0, 0, 28)
portRow.BackgroundTransparency = 1
portRow.Parent = root

local portLabel = Instance.new("TextLabel")
portLabel.Size = UDim2.new(0, 40, 1, 0)
portLabel.BackgroundTransparency = 1
portLabel.Text = "Port"
portLabel.Font = Enum.Font.Gotham
portLabel.TextSize = 12
portLabel.TextColor3 = Color3.fromRGB(154, 163, 178)
portLabel.TextXAlignment = Enum.TextXAlignment.Left
portLabel.Parent = portRow

local portBox = Instance.new("TextBox")
portBox.Size = UDim2.new(0, 90, 1, 0)
portBox.Position = UDim2.new(0, 42, 0, 0)
portBox.BackgroundColor3 = Color3.fromRGB(24, 28, 36)
portBox.TextColor3 = Color3.fromRGB(230, 233, 239)
portBox.Font = Enum.Font.Code
portBox.TextSize = 12
portBox.Text = tostring(port)
portBox.ClearTextOnFocus = false
portBox.Parent = portRow
local portCorner = Instance.new("UICorner")
portCorner.CornerRadius = UDim.new(0, 6)
portCorner.Parent = portBox

local status = Instance.new("TextLabel")
status.LayoutOrder = 5
status.Size = UDim2.new(1, 0, 0, 58)
status.BackgroundColor3 = Color3.fromRGB(20, 24, 31)
status.TextColor3 = Color3.fromRGB(190, 198, 212)
status.Font = Enum.Font.Gotham
status.TextSize = 12
status.TextWrapped = true
status.TextXAlignment = Enum.TextXAlignment.Left
status.TextYAlignment = Enum.TextYAlignment.Top
status.Text = "Ready. Scan the experience to find Sound instances."
status.Parent = root
local statusCorner = Instance.new("UICorner")
statusCorner.CornerRadius = UDim.new(0, 6)
statusCorner.Parent = status
local statusPad = Instance.new("UIPadding")
statusPad.PaddingTop = UDim.new(0, 6)
statusPad.PaddingBottom = UDim.new(0, 6)
statusPad.PaddingLeft = UDim.new(0, 8)
statusPad.PaddingRight = UDim.new(0, 8)
statusPad.Parent = status

function setStatus(text: string)
	status.Text = text
end

local function readConnectionSettings()
	token = trim(tokenBox.Text)
	port = tonumber(portBox.Text) or DEFAULT_PORT
	plugin:SetSetting("RAM_Token", token)
	plugin:SetSetting("RAM_Port", port)
end

-- rows area
local rowsFrame = Instance.new("ScrollingFrame")
rowsFrame.LayoutOrder = 20
rowsFrame.Size = UDim2.new(1, 0, 1, -430)
rowsFrame.Position = UDim2.new(0, 0, 0, 0)
rowsFrame.BackgroundColor3 = Color3.fromRGB(18, 21, 28)
rowsFrame.BorderSizePixel = 0
rowsFrame.ScrollBarThickness = 6
rowsFrame.CanvasSize = UDim2.new(0, 0, 0, 0)
rowsFrame.AutomaticCanvasSize = Enum.AutomaticSize.Y
rowsFrame.Parent = root
local rowsCorner = Instance.new("UICorner")
rowsCorner.CornerRadius = UDim.new(0, 6)
rowsCorner.Parent = rowsFrame
local rowsLayout = Instance.new("UIListLayout")
rowsLayout.SortOrder = Enum.SortOrder.LayoutOrder
rowsLayout.Padding = UDim.new(0, 4)
rowsLayout.Parent = rowsFrame
local rowsPad = Instance.new("UIPadding")
rowsPad.PaddingTop = UDim.new(0, 6)
rowsPad.PaddingBottom = UDim.new(0, 6)
rowsPad.PaddingLeft = UDim.new(0, 6)
rowsPad.PaddingRight = UDim.new(0, 6)
rowsPad.Parent = rowsFrame

local function clearRows()
	for _, child in ipairs(rowsFrame:GetChildren()) do
		if child:IsA("TextButton") or child:IsA("TextLabel") then
			child:Destroy()
		end
	end
end

local function addRow(text: string, order: number, onClick: (() -> ())?)
	local row = Instance.new("TextButton")
	row.LayoutOrder = order
	row.Size = UDim2.new(1, 0, 0, 0)
	row.AutomaticSize = Enum.AutomaticSize.Y
	row.BackgroundColor3 = Color3.fromRGB(26, 31, 41)
	row.TextColor3 = Color3.fromRGB(220, 226, 236)
	row.Font = Enum.Font.Code
	row.TextSize = 11
	row.TextWrapped = true
	row.TextXAlignment = Enum.TextXAlignment.Left
	row.Text = text
	row.BorderSizePixel = 0
	row.Parent = rowsFrame
	local pad = Instance.new("UIPadding")
	pad.PaddingTop = UDim.new(0, 6)
	pad.PaddingBottom = UDim.new(0, 6)
	pad.PaddingLeft = UDim.new(0, 8)
	pad.PaddingRight = UDim.new(0, 8)
	pad.Parent = row
	local corner = Instance.new("UICorner")
	corner.CornerRadius = UDim.new(0, 5)
	corner.Parent = row
	if onClick then
		row.MouseButton1Click:Connect(function()
			local ok, err = xpcall(onClick, debug.traceback)
			if not ok then
				setStatus("Error: " .. tostring(err))
			end
		end)
	else
		row.AutoButtonColor = false
	end
	return row
end

local function refreshRows()
	clearRows()
	local order = 0
	if previewRows then
		for index, row in ipairs(previewRows) do
			local mark = if row.count == 0 then "[ ]" elseif row.selected then "[x]" else "[ ]"
			local text = string.format("%s  %s -> %s\n     %s  (%d Sound instance%s)", mark, row.oldAssetId, row.newAssetId, if row.oldName ~= "" then row.oldName else "audio", row.count, if row.count == 1 then "" else "s")
			if row.count == 0 then
				text ..= "\n     No Sound instance in this place uses the old ID."
			end
			order += 1
			addRow(text, order, function()
				if row.count == 0 then
					return
				end
				row.selected = not row.selected
				refreshRows()
			end)
		end
	end
	local backup = loadBackup()
	if #backup > 0 and (not previewRows or #previewRows == 0) then
		order += 1
		addRow(string.format("Undo backup available: %d Sound instance(s) were replaced and can be restored.", #backup), order, nil)
	end
end

-- ---------------------------------------------------------------------------
-- Scan
-- ---------------------------------------------------------------------------
local function setScan(sounds: { any }, source: string)
	currentScan = { entries = buildEntries(sounds), sounds = sounds, source = source }
	previewRows = nil
	confirmPending = false
	refreshRows()
end

local function scanEntireExperience()
	local seen: { [any]: boolean } = {}
	local sounds = {}
	for _, d in ipairs(game:GetDescendants()) do
		if d:IsA("Sound") and not seen[d] then
			seen[d] = true
			table.insert(sounds, d)
		end
	end
	setScan(sounds, "entire")
	local withIds = 0
	for _, e in ipairs(currentScan.entries) do
		if e.assetId then
			withIds += 1
		end
	end
	setStatus(string.format("Scanned the whole experience: %d Sound instance(s), %d with an audio asset ID. Click Export Audio Manifest to send them to the app.", #sounds, withIds))
end

local function scanSelectedObjects()
	local selected = Selection:Get()
	if #selected == 0 then
		setStatus("Select one or more objects in the Explorer window first.")
		return
	end
	local seen: { [any]: boolean } = {}
	local sounds = collectSounds(selected, seen)
	setScan(sounds, "selected")
	local withIds = 0
	for _, e in ipairs(currentScan.entries) do
		if e.assetId then
			withIds += 1
		end
	end
	setStatus(string.format("Scanned the selection: %d Sound instance(s), %d with an audio asset ID. Click Export Audio Manifest to send them to the app.", #sounds, withIds))
end

local manifestFallback = Instance.new("TextBox")
manifestFallback.LayoutOrder = 21
manifestFallback.Size = UDim2.new(1, 0, 0, 74)
manifestFallback.BackgroundColor3 = Color3.fromRGB(24, 28, 36)
manifestFallback.TextColor3 = Color3.fromRGB(200, 208, 220)
manifestFallback.Font = Enum.Font.Code
manifestFallback.TextSize = 10
manifestFallback.TextWrapped = true
manifestFallback.TextEditable = false
manifestFallback.Visible = false
manifestFallback.PlaceholderText = "Manifest JSON (copy and paste in the app if HTTP is blocked)"
manifestFallback.Parent = root

local function exportManifest()
	readConnectionSettings()
	if not currentScan then
		setStatus("Scan the experience (or selected objects) first, then export the manifest.")
		return
	end
	if token == "" then
		setStatus("Paste the pairing token from the app: Settings > Studio bridge.")
		return
	end
	local instances = {}
	for _, e in ipairs(currentScan.entries) do
		table.insert(instances, {
			name = e.name,
			path = e.path,
			names = e.names,
			soundId = e.soundId,
			assetId = e.assetId,
			container = e.container,
		})
	end
	local body = {
		source = currentScan.source,
		universeId = tostring(game.GameId),
		placeName = game.Name,
		gameName = game.Name,
		instances = instances,
	}
	local ok, res = httpRequest("POST", "/api/manifest", body)
	if ok then
		manifestFallback.Visible = false
		setStatus(string.format("Manifest sent to the app: %d Sound instance(s), %d unique audio ID(s), scan #%s. Open the Experience Scanner section in the app to analyze it.", #instances, tonumber(res.uniqueAudioIds) or 0, tostring(res.scanId)))
	else
		local json = HttpService:JSONEncode(body)
		manifestFallback.Text = json
		manifestFallback.Visible = true
		pcall(function()
			setclipboard(json)
		end)
		setStatus("Could not reach the app on 127.0.0.1:" .. tostring(port) .. " (" .. tostring(res) .. "). The manifest JSON is in the box below (and copied to the clipboard if allowed). Paste it in the app's Experience Scanner > Import manifest JSON.")
	end
end

-- ---------------------------------------------------------------------------
-- Mappings: import, preview, apply, undo
-- ---------------------------------------------------------------------------
local function buildPreview()
	if not currentScan then
		scanEntireExperience()
	end
	previewRows = {}
	if not mappings then
		return
	end
	for _, m in ipairs(mappings) do
		local matches = {}
		local usedOld = 0
		for index, s in ipairs(currentScan.sounds) do
			if s and s.Parent then
				local entry = currentScan.entries[index]
				if entry and entry.assetId == m.oldAssetId then
					table.insert(matches, s)
					usedOld += 1
				end
			end
		end
		table.insert(previewRows, {
			oldAssetId = m.oldAssetId,
			newAssetId = m.newAssetId,
			oldName = m.oldName or "",
			sounds = matches,
			count = usedOld,
			selected = usedOld > 0,
		})
	end
end

local function importMappings()
	readConnectionSettings()
	if token == "" then
		setStatus("Paste the pairing token from the app: Settings > Studio bridge.")
		return
	end
	local ok, res = httpRequest("GET", "/api/mappings", nil)
	if not ok then
		setStatus("Could not load mappings from the app: " .. tostring(res) .. ". Check that the desktop app is running and the token is correct.")
		return
	end
	mappings = res.mappings or {}
	confirmPending = false
	if #mappings == 0 then
		previewRows = {}
		refreshRows()
		setStatus("The app has no completed migrations yet. Upload or migrate audio in the app, then import mappings again.")
		return
	end
	buildPreview()
	refreshRows()
	setStatus(string.format("Imported %d mapping(s) from the app. Click rows to select them, then Apply Replacements.", #mappings))
end

local function previewChanges()
	if not mappings then
		setStatus("Import Replacement Mappings first.")
		return
	end
	buildPreview()
	confirmPending = false
	refreshRows()
	local eligible, total = 0, 0
	for _, r in ipairs(previewRows or {}) do
		if r.count > 0 then
			total += r.count
			if r.selected then
				eligible += r.count
			end
		end
	end
	setStatus(string.format("Preview: %d Sound instance(s) match the imported mappings; %d selected for replacement.", total, eligible))
end

local function applyReplacements()
	if not previewRows then
		previewChanges()
		return
	end
	local selectedRows = {}
	local instanceCount = 0
	for _, row in ipairs(previewRows) do
		if row.selected and row.count > 0 then
			table.insert(selectedRows, row)
			instanceCount += row.count
		end
	end
	if instanceCount == 0 then
		setStatus("Nothing is selected. Click rows to select them, or import mappings and preview again.")
		return
	end

	local backup = loadBackup()
	local reportApplied = {}
	local replaced = 0
	local skipped = 0

	local recordingId: string? = nil
	pcall(function()
		recordingId = ChangeHistoryService:TryBeginRecording("RAM Replace SoundIds")
	end)

	for _, row in ipairs(selectedRows) do
		local rowCount = 0
		for _, sound in ipairs(row.sounds) do
			if sound and sound.Parent then
				local raw = tostring(sound.SoundId)
				if parseAssetId(raw) == row.oldAssetId then
					table.insert(backup, {
						names = pathNames(sound),
						path = joinPath(pathNames(sound)),
						oldSoundId = raw,
						oldAssetId = row.oldAssetId,
						newAssetId = row.newAssetId,
						oldName = row.oldName,
						replacedAt = os.date("!%Y-%m-%dT%H:%M:%SZ"),
					})
					local ok = pcall(function()
						sound.SoundId = soundIdValue(row.newAssetId)
					end)
					if ok then
						replaced += 1
						rowCount += 1
					else
						table.remove(backup)
						skipped += 1
					end
				else
					skipped += 1
				end
			else
				skipped += 1
			end
		end
		if rowCount > 0 then
			table.insert(reportApplied, { oldAssetId = row.oldAssetId, newAssetId = row.newAssetId, count = rowCount })
		end
	end

	if recordingId then
		pcall(function()
			ChangeHistoryService:FinishRecording(recordingId, Enum.FinishRecordingOperation.Commit, {})
		end)
	else
		pcall(function()
			ChangeHistoryService:SetWaypoint("RAM Replace SoundIds")
		end)
	end

	saveBackup(backup)
	confirmPending = false
	previewRows = nil
	refreshRows()

	if replaced > 0 then
		local ok, res = httpRequest("POST", "/api/replaced", { applied = reportApplied, undone = {} })
		if ok then
			setStatus(string.format("Replaced %d Sound instance(s) with migrated audio IDs. %d skipped. A backup was saved, so you can Undo Replacements.", replaced, skipped))
		else
			setStatus(string.format("Replaced %d Sound instance(s) with migrated audio IDs. %d skipped. The app could not be told about the change (%s); the local backup is still saved.", replaced, skipped, tostring(res)))
		end
	else
		setStatus("No Sound IDs were changed. The instances may have changed since the scan; import mappings and preview again.")
	end
end

local function undoReplacements()
	local backup = loadBackup()
	if #backup == 0 then
		setStatus("There is no backup to undo. Backups are created automatically when you apply replacements.")
		return
	end
	local restored = 0
	local failed = 0
	local reportUndone: { any } = {}
	local counts: { [string]: number } = {}
	local newForOld: { [string]: string } = {}

	for _, entry in ipairs(backup) do
		local inst = resolveByNames(entry.names)
		if inst and inst:IsA("Sound") then
			if restoreSoundId(inst, tostring(entry.oldSoundId), entry.oldAssetId) then
				restored += 1
				local oldId = tostring(entry.oldAssetId or "")
				counts[oldId] = (counts[oldId] or 0) + 1
				newForOld[oldId] = tostring(entry.newAssetId or "")
			else
				failed += 1
			end
		else
			failed += 1
		end
	end

	for oldId, count in pairs(counts) do
		table.insert(reportUndone, { oldAssetId = oldId, newAssetId = newForOld[oldId] or "", count = count })
	end

	saveBackup({})
	confirmPending = false
	previewRows = nil
	refreshRows()

	if restored > 0 then
		local ok, res = httpRequest("POST", "/api/replaced", { applied = {}, undone = reportUndone })
		if ok then
			setStatus(string.format("Undo complete: restored %d Sound instance(s) to their previous audio IDs. %d could not be found or restored.", restored, failed))
		else
			setStatus(string.format("Undo complete: restored %d Sound instance(s). %d failed. The app was not notified (%s).", restored, failed, tostring(res)))
		end
	else
		setStatus("Undo failed: none of the saved Sound instances could be found. They may have been renamed or deleted.")
	end
end

-- ---------------------------------------------------------------------------
-- Buttons
-- ---------------------------------------------------------------------------
makeButton("Scan Entire Experience", 6, scanEntireExperience)
makeButton("Scan Selected Objects", 7, scanSelectedObjects)
makeButton("Export Audio Manifest", 8, exportManifest)
makeButton("Import Replacement Mappings", 9, importMappings)
makeButton("Preview Changes", 10, previewChanges)

local applyButton = makeButton("Apply Replacements", 11, function()
	if confirmPending then
		applyReplacements()
	else
		if not previewRows then
			previewChanges()
			if not previewRows then
				return
			end
		end
		local selectedRows = 0
		local instanceCount = 0
		for _, row in ipairs(previewRows) do
			if row.selected and row.count > 0 then
				selectedRows += 1
				instanceCount += row.count
			end
		end
		if instanceCount == 0 then
			setStatus("Nothing is selected. Import mappings and click rows to select them first.")
			return
		end
		confirmPending = true
		pendingCount = instanceCount
		applyButton.Text = string.format("Confirm: replace %d Sound ID%s", instanceCount, if instanceCount == 1 then "" else "s")
		setStatus(string.format("Confirmation needed: change Sound.SoundId on %d instance(s) across %d audio ID(s)? Other Sound properties are not touched. A backup is saved first.", instanceCount, selectedRows))
		return
	end
end)

local cancelButton = makeButton("Cancel Confirmation", 12, function()
	confirmPending = false
	applyButton.Text = "Apply Replacements"
	setStatus("Replacement canceled. Nothing was changed.")
end)
cancelButton.Visible = false

local undoButton = makeButton("Undo Replacements", 13, undoReplacements)

-- Keep the Apply button label in sync with confirmation state.
local function syncApplyButton()
	applyButton.Text = if confirmPending then string.format("Confirm: replace %d Sound ID%s", pendingCount, if pendingCount == 1 then "" else "s") else "Apply Replacements"
	cancelButton.Visible = confirmPending
end
applyButton.MouseButton1Click:Connect(function()
	task.defer(syncApplyButton)
end)
cancelButton.MouseButton1Click:Connect(function()
	task.defer(syncApplyButton)
end)

local hint = Instance.new("TextLabel")
hint.LayoutOrder = 25
hint.Size = UDim2.new(1, 0, 0, 30)
hint.BackgroundTransparency = 1
hint.Font = Enum.Font.Gotham
hint.TextSize = 10
hint.TextColor3 = Color3.fromRGB(120, 128, 144)
hint.TextWrapped = true
hint.TextXAlignment = Enum.TextXAlignment.Left
hint.Text = "Only Sound.SoundId is changed, and only after you confirm. Undo restores from the saved backup. The plugin stays idle until you click a button."
hint.Parent = root

rowsFrame.Size = UDim2.new(1, 0, 0, 240)
manifestFallback.LayoutOrder = 21

refreshRows()
toggleButton.Click:Connect(function()
	widget.Enabled = not widget.Enabled
end)

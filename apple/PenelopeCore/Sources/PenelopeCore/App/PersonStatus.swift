import Foundation

struct PersonStatusEditor: Equatable, Sendable {
    enum SleepEdit: Equatable, Sendable { case bedtime, wakePlan }

    enum Draft: Equatable, Sendable {
        case sleep(SleepEdit, Date?)
        case note(String)
    }

    enum Problem: Equatable, Sendable { case invalid, forbidden, unconfirmed }

    var draft: Draft?
    var nextAttempt = 0
    var saving: Int?
    var problem: Problem?

    static let noteLimit = 100

    static func validNote(_ text: String) -> Bool {
        let scalars = text.unicodeScalars
        guard scalars.count <= noteLimit else { return false }
        var visible = false
        for scalar in scalars {
            switch scalar.value {
            case 0x2028...0x202E, 0x2066...0x2069: return false
            default: break
            }
            switch scalar.properties.generalCategory {
            case .control: return false
            case .format: break
            default: visible = visible || !scalar.properties.isWhitespace
            }
        }
        return visible
    }
}

extension AppState {
    private var editingOwnPersonStatus: Bool {
        guard let home = snapshot, home.you.personStatus != nil else { return false }
        return talk.profile == home.you.ref
    }

    mutating func reducePersonStatus(_ event: AppEvent, now: Date?) -> AppEffect? {
        if !editingOwnPersonStatus {
            personStatusEditor.draft = nil
            personStatusEditor.problem = nil
        }
        if case .personStatusEditCancelled = event, personStatusEditor.saving == nil {
            personStatusEditor.draft = nil
            personStatusEditor.problem = nil
            return nil
        }
        guard !inBackground, case .connected(let origin) = session else {
            personStatusEditor.saving = nil
            return nil
        }
        if case .requestFinished(_, .personStatus(_, let attempt), let result) = event,
            personStatusEditor.saving == attempt {
            personStatusEditor.saving = nil
            if case .personStatus = result {
                personStatusEditor.draft = nil
            } else if editingOwnPersonStatus {
                switch result {
                case .failed(400, _): personStatusEditor.problem = .invalid
                case .failed(403, _): personStatusEditor.problem = .forbidden
                default: personStatusEditor.problem = .unconfirmed
                }
            }
            return nil
        }
        guard editingOwnPersonStatus, let current = snapshot?.you.personStatus else { return nil }
        let asleep = current.sleep?.state == .asleep
        if case .sleep(let kind, _) = personStatusEditor.draft, (kind == .wakePlan) != asleep {
            personStatusEditor.draft = nil
            personStatusEditor.problem = nil
        }
        guard connection != nil, personStatusEditor.saving == nil else { return nil }
        func suggestedWake(after now: Date) -> Date {
            Date(timeIntervalSince1970: (floor(now.timeIntervalSince1970 / 60) + 8 * 60) * 60)
        }
        let change: HousePersonStatusChange
        switch event {
        case .personStatusSleepOpened where !asleep && personStatusEditor.draft == nil:
            personStatusEditor.draft = .sleep(.bedtime, nil)
            personStatusEditor.problem = nil
            return nil
        case .personStatusWakePlanOpened where asleep && personStatusEditor.draft == nil:
            guard let time = current.sleep?.wakeAt.flatMap(AppProps.timestamp) ?? now.map(suggestedWake) else { return nil }
            personStatusEditor.draft = .sleep(.wakePlan, time)
            personStatusEditor.problem = nil
            return nil
        case .personStatusWakePlanChanged(let planned):
            guard case .sleep(.bedtime, _) = personStatusEditor.draft, let now else { return nil }
            personStatusEditor.draft = .sleep(.bedtime, planned ? suggestedWake(after: now) : nil)
            personStatusEditor.problem = nil
            return nil
        case .personStatusWakeTimeChanged(let date):
            guard case .sleep(let kind, .some) = personStatusEditor.draft else { return nil }
            personStatusEditor.draft = .sleep(kind, date)
            personStatusEditor.problem = nil
            return nil
        case .personStatusSleepRequested:
            guard case .sleep(_, let wakeAt) = personStatusEditor.draft else { return nil }
            if let wakeAt, !(now.map { wakeAt > $0 } ?? false) { return nil }
            change = .asleep(wakeAt: wakeAt)
        case .personStatusAwakeRequested where asleep && personStatusEditor.draft == nil:
            change = .awake
        case .personStatusWakePlanDeleted where current.sleep?.wakeAt != nil:
            guard case .sleep(.wakePlan, _) = personStatusEditor.draft else { return nil }
            change = .asleep(wakeAt: nil)
        case .personStatusNoteOpened where personStatusEditor.draft == nil:
            personStatusEditor.draft = .note(current.note?.text ?? "")
            personStatusEditor.problem = nil
            return nil
        case .personStatusNoteChanged(let text):
            guard case .note = personStatusEditor.draft else { return nil }
            personStatusEditor.draft = .note(text)
            personStatusEditor.problem = nil
            return nil
        case .personStatusNoteSaved:
            guard case .note(let text) = personStatusEditor.draft, PersonStatusEditor.validNote(text) else { return nil }
            change = .note(text)
        case .personStatusNoteDeleted where current.note != nil:
            guard case .note = personStatusEditor.draft else { return nil }
            change = .note(nil)
        default: return nil
        }
        personStatusEditor.nextAttempt += 1
        let attempt = personStatusEditor.nextAttempt
        personStatusEditor.saving = attempt
        personStatusEditor.problem = nil
        return .houseRequest(origin, generation: generation, .personStatus(change, attempt: attempt))
    }
}

public struct PersonStatusProps: Equatable, Sendable {
    public struct NoteForm: Equatable, Sendable {
        public let text: String
        public let count: String
        public let problem: String?
        public let delete: ActionProps?
    }

    public struct SleepForm: Equatable, Sendable {
        public let optionalPlan: ActionProps?
        public let wakeAt: Date?
        public let clearPlan: ActionProps?
    }

    public struct Editor: Equatable, Sendable {
        public let sleep: ActionProps
        public let changeWakePlan: ActionProps?
        public let sleepForm: SleepForm?
        public let note: ActionProps
        public let noteForm: NoteForm?
        public let cancel: ActionProps?
        public let inputEnabled: Bool
        public let busy: Bool
        public let problem: String?
    }

    public let asleep: Bool
    public let sleep: String?
    public let note: String?
    public let writtenAt: String?
    public let editor: Editor?
}

extension AppProps {
    static func personSleep(_ sleep: HousePersonStatus.Sleep?, calendar: Calendar, now: Date?) -> String? {
        guard let sleep, sleep.state == .asleep else { return nil }
        guard let raw = sleep.wakeAt, let time = wakeTime(raw, calendar: calendar), let date = timestamp(raw) else { return "寝ている" }
        if let now, now >= date { return "起きる予定（\(time)）を過ぎています" }
        return "寝ている・\(time) に起きる予定"
    }

    public static func nextPersonStatusRefresh(_ state: AppState, after now: Date, calendar: Calendar) -> Date? {
        guard !state.inBackground, let home = state.snapshot else { return nil }
        let residents = [home.you] + home.away + home.rooms.flatMap(\.occupants)
        var deadlines = residents.compactMap { resident -> Date? in
            guard let sleep = resident.personStatus?.sleep, sleep.state == .asleep else { return nil }
            return sleep.wakeAt.flatMap(timestamp)
        }
        if case .sleep(_, let wakeAt?) = state.personStatusEditor.draft { deadlines.append(wakeAt) }
        if state.talk.profile != nil, residents.contains(where: { $0.personStatus?.note != nil }),
            let midnight = calendar.dateInterval(of: .day, for: now)?.end { deadlines.append(midnight) }
        return deadlines.filter { $0 > now }.min()
    }

    static func personStatus(_ status: HousePersonStatus, editor state: AppState?, calendar: Calendar, now: Date?) -> PersonStatusProps {
        let asleep = status.sleep?.state == .asleep
        let sleep = personSleep(status.sleep, calendar: calendar, now: now)
            ?? (status.sleep != nil ? "起きている" : state != nil ? "未設定" : nil)
        let written = status.note.flatMap { note -> String? in
            guard let day = timestamp(note.writtenAt), let time = wakeTime(note.writtenAt, calendar: calendar) else { return nil }
            return "\(noteDay(day, now: now, calendar: calendar)) \(time) に記入"
        }
        let note = status.note?.text ?? (state != nil ? "まだ一言はありません" : nil)
        return PersonStatusProps(asleep: asleep, sleep: sleep, note: note, writtenAt: written,
            editor: state.map { personStatusEditor($0, status: status, asleep: asleep, now: now) })
    }

    private static func noteDay(_ date: Date, now: Date?, calendar: Calendar) -> String {
        if let now {
            let day = calendar.startOfDay(for: date)
            let today = calendar.startOfDay(for: now)
            switch calendar.dateComponents([.day], from: day, to: today).day {
            case 0: return "今日"
            case 1: return "昨日"
            default: break
            }
        }
        let format = Date.FormatStyle(locale: Locale(identifier: "ja_JP"), calendar: calendar, timeZone: calendar.timeZone)
            .month().day().weekday(.abbreviated)
        let showYear = now.map { !calendar.isDate(date, equalTo: $0, toGranularity: .year) } ?? true
        return date.formatted(showYear ? format.year() : format)
    }

    private static func personStatusEditor(_ state: AppState, status: HousePersonStatus, asleep: Bool, now: Date?) -> PersonStatusProps.Editor {
        let draft = state.personStatusEditor
        let busy = draft.saving != nil
        let enabled = state.connection != nil && !busy
        let idle = draft.draft == nil
        let changeWakePlan: ActionProps?
        let sleepForm: PersonStatusProps.SleepForm?
        let sleep: ActionProps
        let future: Bool
        if case .sleep(let kind, let time) = draft.draft {
            let bedtime = kind == .bedtime
            let optionalPlan = bedtime ? ActionProps(label: "起きる予定（任意）",
                event: .personStatusWakePlanChanged(time == nil), enabled: enabled) : nil
            let clearPlan = !bedtime && status.sleep?.wakeAt != nil
                ? ActionProps(label: "予定を消す", event: .personStatusWakePlanDeleted, enabled: enabled) : nil
            sleepForm = .init(optionalPlan: optionalPlan, wakeAt: time, clearPlan: clearPlan)
            changeWakePlan = nil
            future = time.map { time in now.map { time > $0 } ?? false } ?? true
            sleep = ActionProps(label: bedtime ? "寝る" : "保存", event: .personStatusSleepRequested, enabled: enabled && future)
        } else {
            sleepForm = nil
            changeWakePlan = asleep ? ActionProps(label: "予定を変える", event: .personStatusWakePlanOpened, enabled: enabled && idle) : nil
            future = true
            sleep = ActionProps(label: asleep ? "起きた" : "寝る",
                event: asleep ? .personStatusAwakeRequested : .personStatusSleepOpened, enabled: enabled && idle)
        }
        let noteForm: PersonStatusProps.NoteForm?
        let note: ActionProps
        if case .note(let text) = draft.draft {
            let limit = PersonStatusEditor.noteLimit
            let valid = PersonStatusEditor.validNote(text)
            noteForm = PersonStatusProps.NoteForm(text: text, count: "\(text.unicodeScalars.count) / \(limit) 文字",
                problem: !text.isEmpty && !valid ? "空白だけでない一言を、\(limit) 文字以内の 1 行で入力してください。" : nil,
                delete: status.note.map { _ in ActionProps(label: "一言を削除", event: .personStatusNoteDeleted, enabled: enabled) })
            note = ActionProps(label: "保存", event: .personStatusNoteSaved, enabled: enabled && valid)
        } else {
            noteForm = nil
            note = ActionProps(label: status.note == nil ? "一言を書く" : "一言を編集", event: .personStatusNoteOpened, enabled: enabled && idle)
        }
        let problem: String? = switch draft.problem {
        case .invalid: "更新できませんでした。入力を確認してください。"
        case .forbidden: "更新が拒否されました。画面を開き直してください。"
        case .unconfirmed: "更新を確認できませんでした。接続と表示を確認してください。"
        case nil: !future ? "起きる予定には未来の日時を指定してください。" : nil
        }
        return PersonStatusProps.Editor(sleep: sleep, changeWakePlan: changeWakePlan, sleepForm: sleepForm, note: note,
            noteForm: noteForm, cancel: idle ? nil : ActionProps(label: "やめる", event: .personStatusEditCancelled, enabled: !busy),
            inputEnabled: enabled, busy: busy, problem: problem)
    }
}

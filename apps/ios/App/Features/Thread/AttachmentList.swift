import FlintModel
import SwiftUI

/// The files attached to a message, one 44 pt row each. Tapping one downloads it and opens Quick Look.
struct AttachmentList: View {
    let attachments: [AttachmentInfo]
    /// The one being downloaded; it shows progress and the others wait.
    var opening: Int?
    let onOpen: (AttachmentInfo) -> Void
    var onShare: ([AttachmentInfo]) -> Void = { _ in }

    var body: some View {
        if !attachments.isEmpty {
            VStack(spacing: FlintMetrics.Space.s2) {
                ForEach(attachments) { attachment in
                    Button { onOpen(attachment) } label: {
                        HStack(spacing: FlintMetrics.Space.s3) {
                            FlintIconView(icon: Self.icon(for: attachment.contentType), size: 18, color: FlintColor.fg2)
                            Text(attachment.filename).flintText(.bodyMedium).lineLimit(1).truncationMode(.middle)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            if opening == attachment.id { ProgressView().controlSize(.small) } else {
                                Text(FlintFormat.fileSize(attachment.size)).flintText(.data, color: FlintColor.fg3)
                            }
                        }
                        .padding(.horizontal, FlintMetrics.Space.s3)
                        .frame(minHeight: 48)
                        .overlay(RoundedRectangle(cornerRadius: FlintMetrics.Radius.control).stroke(FlintColor.lineStrong, lineWidth: 1))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(FlintPressStyle())
                    .disabled(opening != nil)
                    .contextMenu {
                        Button(String(localized: "Open", table: "Thread"), systemImage: "eye") { onOpen(attachment) }
                        Button(String(localized: "Share or save", table: "Thread"), systemImage: "square.and.arrow.up") { onShare([attachment]) }
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("\(attachment.filename), \(FlintFormat.fileSize(attachment.size))")
                    .accessibilityHint(String(localized: "Opens a preview", table: "Thread"))
                    .accessibilityIdentifier("thread.attachment.\(attachment.id)")
                }
                if attachments.count > 1 {
                    Button { onShare(attachments) } label: { Text("Share or save all \(attachments.count)", tableName: "Thread") }
                        .buttonStyle(FlintButtonStyle(kind: .ghost))
                        .disabled(opening != nil)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityIdentifier("thread.attachments.shareAll")
                }
            }
        }
    }

    static func icon(for contentType: String) -> FlintIcon {
        let type = contentType.lowercased()
        if type.hasPrefix("image/") { return .image }
        if type.hasPrefix("text/") || type == "application/pdf" { return .fileText }
        return .paperclip
    }
}
